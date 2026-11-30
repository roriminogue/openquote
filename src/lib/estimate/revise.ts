import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { resolveAiConfig } from "@/lib/ai/config";
import { costMicroUsd } from "@/lib/ai/cost";
import { AiNotConfiguredError, languageModel } from "@/lib/ai/models";
import { requireMember } from "@/lib/auth";
import type { PartialDraft } from "@/app/estimates/new/new-estimate";
import { saveEstimateEdits } from "./edit";
import { EstimateEditInput, toEditGroups } from "./edit-schema";
import { generateEstimateDraft } from "./generate";
import type { EstimateDraft } from "./draft";
import { loadGenerationInputs, saveRevisedEstimate } from "./persist";
import { priceDraft, pricePartialDraft, scopeWithCalculators, validateEstimate } from "./price";
import { buildRevisionPrompt } from "./prompt";
import { getEstimate } from "./queries";
import { describeGenerationError } from "./run";

// "Not quite right?" on the estimate screen: the tradie says what to change and the AI prices the estimate again
// from where it stands now (hand changes included), through the same calculators, rates and price book. The
// estimate as it was is kept in the new version so Undo can put it back.

const PARTIAL_INTERVAL_MS = 200;
export const REVISE_MAX_CHARS = 2000;

export type ReviseResult = { ok: true; warnings: string[] } | { ok: false; error: string; aborted?: boolean };

type Snapshot = { draft?: EstimateDraft; request?: string; before?: unknown; undid?: number };

export async function reviseEstimate(
  estimateId: string,
  request: string,
  on: { partial?: (draft: PartialDraft) => void; thinking?: (summary: string) => void },
  signal?: AbortSignal,
): Promise<ReviseResult> {
  const wanted = request.trim();
  if (wanted.length < 3) return { ok: false, error: "Say what you'd like changed." };
  if (wanted.length > REVISE_MAX_CHARS) return { ok: false, error: "Keep it under 2,000 characters." };
  const member = await requireMember();

  const data = await getEstimate(member.orgId, estimateId);
  if (!data) return { ok: false, error: "That estimate couldn't be found." };
  const e = data.estimate;
  if (e.status === "accepted") return { ok: false, error: "Your client has accepted this quote, so it can't be changed." };

  const config = await resolveAiConfig(member.orgId);
  let model;
  try {
    model = languageModel(config, "smart");
  } catch (err) {
    if (err instanceof AiNotConfiguredError) return { ok: false, error: err.message };
    throw err;
  }

  const versions = await db
    .select({ version: schema.estimateVersions.version, createdBy: schema.estimateVersions.createdBy, snapshot: schema.estimateVersions.snapshot })
    .from(schema.estimateVersions)
    .where(eq(schema.estimateVersions.estimateId, estimateId))
    .orderBy(desc(schema.estimateVersions.version));
  // The history still in effect: an AI change that was undone is forgotten (its draft and its request).
  const undone = new Set(versions.map((v) => (v.snapshot as Snapshot | null)?.undid).filter((n): n is number => typeof n === "number"));
  const snaps = versions.filter((v) => !undone.has(v.version)).map((v) => ({ ...v, snapshot: (v.snapshot ?? {}) as Snapshot }));
  const earlierRequests = snaps
    .map((v) => v.snapshot.request)
    .filter((r): r is string => typeof r === "string")
    .reverse();

  const { org, rateRules, instructions } = await loadGenerationInputs(member.orgId);
  const aliased = rateRules.map((r, i) => ({ ...r, id: `R${i + 1}`, dbId: r.id }));
  const aliasOf = new Map(aliased.map((r) => [r.dbId, r.id]));

  // Stages the calculators built, known only from the last AI draft's fences and decks (never guessed from names:
  // a Colorbond fence has a "Gate" stage too). If none of them is on the estimate any more (taken out by hand), the
  // draft no longer describes it, so the calculators' inputs count as unknown.
  let lastDraft = snaps.find((v) => v.createdBy === "ai" && v.snapshot.draft)?.snapshot.draft ?? null;
  const calculatorStages = new Set(
    lastDraft ? priceDraft({ groups: [], fences: lastDraft.fences, decks: lastDraft.decks }, aliased).map((g) => g.name) : [],
  );
  if (!data.groups.some((g) => calculatorStages.has(g.name))) {
    lastDraft = null;
    calculatorStages.clear();
  }

  const { system, prompt } = buildRevisionPrompt({
    description: e.description,
    siteAddress: e.siteAddress,
    org,
    rateRules: aliased,
    instructions,
    request: wanted,
    earlierRequests,
    current: {
      title: e.title,
      summary: e.summary,
      scope: e.scope ?? [],
      assumptions: e.assumptions ?? [],
      exclusions: e.exclusions ?? [],
      alternatives: e.alternatives ?? [],
      fences: lastDraft?.fences ?? null,
      decks: lastDraft?.decks ?? null,
      groups: data.groups.map((g) => ({
        name: g.name,
        calculator: calculatorStages.has(g.name),
        lines: g.lines.map((l) => ({
          description: l.description,
          type: l.type,
          qty: l.qty,
          unit: l.unit,
          unitCostCents: l.unitCostCents,
          rateRuleId: l.source === "rate_rule" && l.sourceRef ? (aliasOf.get(l.sourceRef) ?? null) : null,
          priceBookId: l.source === "price_book" ? l.sourceRef : null,
          notes: l.notes,
        })),
      })),
    },
  });

  const before: EstimateEditInput = {
    title: e.title,
    siteAddress: e.siteAddress,
    summary: e.summary,
    scope: e.scope ?? [],
    assumptions: e.assumptions ?? [],
    exclusions: e.exclusions ?? [],
    alternatives: e.alternatives ?? [],
    groups: toEditGroups(data.groups),
  };

  let lastPartialAt = 0;
  let lastThinkingAt = 0;
  try {
    const { draft, usage } = await generateEstimateDraft({
      model: model.model,
      system,
      prompt,
      abortSignal: signal,
      onPartial: (partial) => {
        const now = Date.now();
        if (now - lastPartialAt < PARTIAL_INTERVAL_MS) return;
        lastPartialAt = now;
        on.partial?.(pricePartialDraft(partial, aliased));
      },
      onThinking: (summary) => {
        const now = Date.now();
        if (now - lastThinkingAt < PARTIAL_INTERVAL_MS) return;
        lastThinkingAt = now;
        on.thinking?.(summary);
      },
    });

    const groups = priceDraft(draft, aliased).map((g) => ({
      ...g,
      lines: g.lines.map((l) => ({
        ...l,
        sourceRef: l.source === "rate_rule" ? (aliased.find((r) => r.id === l.sourceRef)?.dbId ?? null) : l.sourceRef,
      })),
    }));
    if (!groups.some((g) => g.lines.length > 0)) return { ok: false, error: "The AI came back with no lines. Try saying it another way." };

    const saved = await saveRevisedEstimate({
      orgId: member.orgId,
      estimateId,
      fromVersion: e.currentVersion,
      request: wanted,
      draft: { ...draft, scope: scopeWithCalculators(draft) },
      groups,
      before,
      usage: {
        provider: config.provider,
        model: model.modelId,
        ...usage,
        costMicroUsd: costMicroUsd(model.modelId, usage.inputTokens, usage.outputTokens),
      },
    });
    if (saved == null) return { ok: false, error: "The estimate changed while the AI was working, so nothing was saved. Try again." };
    return { ok: true, warnings: validateEstimate(e.description, groups) };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "Stopped.", aborted: true };
    return { ok: false, error: describeGenerationError(err) };
  }
}

/** Puts the estimate back as it was before the latest AI change, if that change is still the latest version. */
export async function undoRevision(estimateId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const member = await requireMember();
  const [estimate] = await db
    .select({ currentVersion: schema.estimates.currentVersion })
    .from(schema.estimates)
    .where(and(eq(schema.estimates.id, estimateId), eq(schema.estimates.orgId, member.orgId)));
  if (!estimate) return { ok: false, error: "That estimate couldn't be found." };
  const [latest] = await db
    .select({ createdBy: schema.estimateVersions.createdBy, snapshot: schema.estimateVersions.snapshot })
    .from(schema.estimateVersions)
    .where(and(eq(schema.estimateVersions.estimateId, estimateId), eq(schema.estimateVersions.version, estimate.currentVersion)));
  const before = EstimateEditInput.safeParse((latest?.snapshot as Snapshot | undefined)?.before);
  if (latest?.createdBy !== "ai" || !before.success) {
    return { ok: false, error: "There's no AI change to undo: the estimate has changed since." };
  }
  if (!(await saveEstimateEdits(member.orgId, estimateId, before.data, "Undid the AI change", { undid: estimate.currentVersion }))) {
    return { ok: false, error: "This estimate can't be changed: the client has already accepted it." };
  }
  return { ok: true };
}
