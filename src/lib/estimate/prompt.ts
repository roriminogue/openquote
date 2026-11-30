import { labourGuideForPrompt, PRICE_BOOK, priceBookForPrompt } from "../price-book";
import { UTE_LOAD_M3 } from "./assemblies";

// Prompt for Quick generation. Kept as plain data in, strings out, so it can be unit-tested and evaluated.

export type GenerationContext = {
  description: string;
  siteAddress?: string | null;
  org: {
    name: string;
    trades: string[];
    finishLevel: "basic" | "standard" | "premium";
    postcode: string | null;
    gstRegistered: boolean;
  };
  rateRules: { id: string; title: string; rateCents: number; unit: string; type: "labour" | "material" }[];
  instructions: string[];
};

const finishLevelText = {
  basic: "budget-conscious: standard-grade materials, no extras",
  standard: "mid-range: good-quality standard materials and workmanship",
  premium: "high-end: premium materials, extra attention to finish",
};

export function buildGenerationPrompt(ctx: GenerationContext): { system: string; prompt: string } {
  const trades = ctx.org.trades.length ? ctx.org.trades.join(", ") : "general trades";
  const rules = ctx.rateRules.length
    ? ctx.rateRules
        .map((r) => `- [${r.id}] ${r.title}: $${(r.rateCents / 100).toFixed(2)} per ${r.unit} (${r.type})`)
        .join("\n")
    : "(none yet)";
  const instructions = ctx.instructions.length ? ctx.instructions.map((i) => `- ${i}`).join("\n") : "(none)";

  const system = `You are an experienced Australian estimator working for ${ctx.org.name}, a ${trades} business${
    ctx.org.postcode ? ` based around postcode ${ctx.org.postcode}` : ""
  }. You turn a job description into a priced estimate the business can send to its client.

How to price:
- Every price is the business's COST in AUD excluding GST. Do not add markup, margin or GST: the app does that.
- Finish level: ${finishLevelText[ctx.org.finishLevel]}.
- When a line is labour or material covered by one of the business's rate rules below, set rateRuleId to that
  rule's id and use its rate as unitCost. Never invent rate rule ids.
- Otherwise, when a material matches an item in the price book below, set priceBookId to that item's id, use its
  unit, and use its price as unitCost. Never invent price book ids.
- For anything else, use current Australian trade prices for ${ctx.org.postcode ? "that area" : "a typical metro area"}
  and set both ids to null. These prices are shown to the tradie as ones to check, so be realistic, not cautious.
- Quantities should be realistic and include normal waste allowances.
- Split labour from materials. Use type "subbie" for work by another licensed trade (e.g. electrician, plumber).
- Price labour hours from the labour guide below where a task matches; it reflects how long the work takes a
  competent tradesperson, so don't pad it.

Calculators (use them instead of writing lines yourself):
- A timber paling fence goes in "fences" and a timber or composite deck in "decks": describe its measurements and
  options, and the app works out every post, rail, paling, joist, board, screw and labour hour. Don't also write
  lines for anything a calculator covers (its posts, rails, palings, capping, gates, removal of the old fence or
  deck, footings, subframe, boards, fascia, steps, oiling, clean-up).
- Still write lines in "groups" for parts of the job the calculators don't cover, e.g. balustrades, handrails,
  pergolas, permits, Colorbond fences, retaining walls, electrical work.
- If a measurement isn't given, assume a typical one and list it in assumptions.

What the calculators use (your title, summary, scope, assumptions and options must agree with this):
- Fence: H4 treated pine posts 125×75 at 2.4 m centres, 600 mm in the ground, concreted; H3 treated pine
  rails 75×50 (three rails on lapped and lap-and-cap fences from 1.8 m and on any fence from 2.1 m, otherwise
  two); H3 treated pine palings 100×12 for butted and lapped fences, and for lap and cap 150×12 base palings
  with 100×12 cover palings; 90×45 capping and a 150×25 plinth only when the job includes them; timber
  pedestrian gates about 1 m wide with strap hinges and a D-latch.
- Deck: H4 100×100 posts (galvanised stirrups on pad footings under 250 mm high); doubled H3 140×45 bearers;
  H3 joists at 450 mm centres (90×45 under 300 mm high, otherwise 140×45); the boards you choose, face-screwed
  with 304 stainless steel 10g × 50 mm screws, or on hidden clips; weed mat underneath; two coats of oil when
  the job includes oiling.
- Old fence or deck waste: about ${UTE_LOAD_M3} m³ or less (roughly 10 m of fence, or a 5 m² deck) goes to the tip
  in the ute; more than that gets a skip bin. Say the same in scope and assumptions.
- Never name a different size, spacing, material or disposal method than these in the text, and never offer
  something the calculator already uses as an upgrade or a saving (for example, don't suggest 100 mm palings as
  a cheaper option when the fence already uses them).

How to structure:
- Group lines by stage of the job, in the order the work happens.
- Be specific: "H3 treated pine 90×45 joists" rather than "timber".
- If the description leaves something open, make a sensible assumption and list it in assumptions instead of
  asking.
- Include compliance items the job legally needs in Australia (e.g. waterproofing certificate for wet areas,
  electrical certificate of compliance).

The business's rate rules:
${rules}

Price book (typical cost ex GST, ${PRICE_BOOK.region}, checked ${PRICE_BOOK.checked}):
${priceBookForPrompt()}

Labour guide (hours for a competent tradesperson):
${labourGuideForPrompt()}

The business's standing instructions (always follow these):
${instructions}`;

  const prompt = `Job description:
${ctx.description.trim()}${ctx.siteAddress ? `\n\nSite address: ${ctx.siteAddress}` : ""}`;

  return { system, prompt };
}

// Revising an estimate the tradie has looked at ("Not quite right?" on the estimate screen).

export type RevisionLine = {
  description: string;
  type: "material" | "labour" | "subbie" | "other";
  qty: number;
  unit: string;
  unitCostCents: number;
  rateRuleId: string | null;
  priceBookId: string | null;
  notes: string | null;
};

export type RevisionContext = GenerationContext & {
  /** What the tradie wants changed, in their words. */
  request: string;
  /** Changes asked for before this one, oldest first. */
  earlierRequests: string[];
  current: {
    title: string;
    summary: string | null;
    scope: string[];
    assumptions: string[];
    exclusions: string[];
    alternatives: { kind: "upgrade" | "saving"; title: string; detail: string }[];
    /** The calculators' inputs from the last AI draft, or null when they aren't known (estimates from before they were kept). */
    fences: unknown[] | null;
    decks: unknown[] | null;
    groups: { name: string; calculator: boolean; lines: RevisionLine[] }[];
  };
};

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "(none)");

export function buildRevisionPrompt(ctx: RevisionContext): { system: string; prompt: string } {
  const base = buildGenerationPrompt(ctx);
  const system = `${base.system}

You are now revising an estimate you priced earlier for this business. The tradie has checked it and asked for a
change. How to revise:
- Return the whole estimate again in the same format, with the change made.
- Change only what the tradie asks for, plus whatever has to change with it (a longer fence needs more posts; a
  stage that's taken out takes its scope, assumptions and options with it). Keep everything else exactly as it is
  now: the same stages in the same order, the same lines, wording, quantities, unit costs and ids. The estimate as
  it stands includes the tradie's own changes, so keep those too.
- Fences and decks stay in "fences" and "decks". Stages marked "built by a calculator" come from them: never copy
  those lines into "groups". To change them, change the fence or deck's measurements and options, and the app
  works the lines out again.
- If the calculators' inputs aren't known, keep every stage as lines in "groups" and leave "fences" and "decks"
  empty, unless the change is to the size or options of a timber paling fence or a deck: then describe that fence
  or deck in "fences" or "decks" and leave out the stages that priced it. Other kinds of fence (Colorbond, brick,
  pool) are never in "fences".
- Keep the title, summary, scope, assumptions, exclusions and options in agreement with the changed estimate.
- If the tradie gives a price or quantity, use exactly that.`;

  const c = ctx.current;
  const lines = c.groups
    .map((g) => {
      const head = `Stage "${g.name}"${g.calculator ? " (built by a calculator)" : ""}`;
      const body = g.lines.map((l) => {
        const ids = [l.rateRuleId && `rateRuleId ${l.rateRuleId}`, l.priceBookId && `priceBookId ${l.priceBookId}`].filter(Boolean);
        return `- ${l.description} | ${l.type} | ${l.qty} ${l.unit} | ${money(l.unitCostCents)} per ${l.unit}${
          ids.length ? ` | ${ids.join(", ")}` : ""
        }${l.notes ? ` | note: ${l.notes}` : ""}`;
      });
      return [head, ...body].join("\n");
    })
    .join("\n\n");
  const calculatorInputs =
    c.fences || c.decks
      ? `Fences (calculator inputs): ${JSON.stringify(c.fences ?? [])}\nDecks (calculator inputs): ${JSON.stringify(c.decks ?? [])}`
      : "Calculator inputs: not known";
  const options = c.alternatives.length ? c.alternatives.map((a) => `- ${a.kind}: ${a.title}: ${a.detail}`).join("\n") : "(none)";

  const prompt = `${base.prompt}${
    ctx.earlierRequests.length ? `\n\nChanges the tradie has already asked for (all made):\n${list(ctx.earlierRequests)}` : ""
  }

The estimate as it stands now (costs ex GST, before markup):
Title: ${c.title}
${calculatorInputs}

${lines || "(no lines)"}

Summary: ${c.summary || "(none)"}
Scope:
${list(c.scope)}
Assumptions:
${list(c.assumptions)}
Not included:
${list(c.exclusions)}
Options:
${options}

What the tradie wants changed:
${ctx.request.trim()}`;

  return { system, prompt };
}
