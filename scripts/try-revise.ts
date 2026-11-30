// Tries "Not quite right?" end to end without a database: prices a job, asks for a change, and prints what moved.
// Spends real AI credit (about US$0.10–0.20 a run).
// Usage: npm run ai:revise -- "<job description>" "<change>"
import { config } from "dotenv";
config({ path: ".env.local" });

import { createAnthropic } from "@ai-sdk/anthropic";
import { costMicroUsd } from "../src/lib/ai/cost";
import { generateEstimateDraft } from "../src/lib/estimate/generate";
import { priceDraft, type PricedGroup } from "../src/lib/estimate/price";
import { buildGenerationPrompt, buildRevisionPrompt } from "../src/lib/estimate/prompt";
import { formatAud } from "../src/lib/pricing";

const description = process.argv[2] ?? "Replace 20 m of old 1.8 m paling fence along the back boundary, lapped palings, with one pedestrian gate. Easy access.";
const request = process.argv[3] ?? "Make it 30 m instead, and take out the gate. Add a council permit allowance of $250.";
const modelId = process.env.AI_MODEL ?? "claude-sonnet-5-5";
const model = createAnthropic()(modelId);
const org = { name: "Bench Carpentry", trades: ["carpenter"], finishLevel: "standard" as const, postcode: "3056", gstRegistered: true };

const cost = (groups: PricedGroup[]) => groups.flatMap((g) => g.lines).reduce((s, l) => s + Math.round(l.qty * l.unitCostCents), 0);
const show = (groups: PricedGroup[]) =>
  groups.map((g) => `  ${g.name}\n${g.lines.map((l) => `    ${l.qty} ${l.unit}  ${l.description}  ${formatAud(l.unitCostCents)}`).join("\n")}`).join("\n");

async function main() {
  const first = buildGenerationPrompt({ description, org, rateRules: [], instructions: [] });
  const a = await generateEstimateDraft({ model, ...first });
  const before = priceDraft(a.draft, []);
  console.log(`BEFORE: ${a.draft.title}, cost ${formatAud(cost(before))}\nfences ${JSON.stringify(a.draft.fences)}\n${show(before)}\n`);

  const calculated = new Set(priceDraft({ groups: [], fences: a.draft.fences, decks: a.draft.decks }, []).map((g) => g.name));
  const second = buildRevisionPrompt({
    description,
    org,
    rateRules: [],
    instructions: [],
    request,
    earlierRequests: [],
    current: {
      title: a.draft.title,
      summary: a.draft.summary,
      scope: a.draft.scope,
      assumptions: a.draft.assumptions,
      exclusions: a.draft.exclusions,
      alternatives: a.draft.alternatives,
      fences: a.draft.fences,
      decks: a.draft.decks,
      groups: before.map((g) => ({
        name: g.name,
        calculator: calculated.has(g.name),
        lines: g.lines.map((l) => ({
          ...l,
          rateRuleId: null,
          priceBookId: l.source === "price_book" ? l.sourceRef : null,
        })),
      })),
    },
  });
  const b = await generateEstimateDraft({ model, ...second });
  const after = priceDraft(b.draft, []);
  console.log(`AFTER (“${request}”): ${b.draft.title}, cost ${formatAud(cost(after))}\nfences ${JSON.stringify(b.draft.fences)}\n${show(after)}\n`);
  console.log("scope:", b.draft.scope);
  const usd = [a.usage, b.usage].reduce((s, u) => s + (costMicroUsd(modelId, u.inputTokens, u.outputTokens) ?? 0), 0) / 1e6;
  console.log(`AI cost US$${usd.toFixed(3)} (${modelId})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
