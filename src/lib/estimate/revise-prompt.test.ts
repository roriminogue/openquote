import { describe, expect, it } from "vitest";
import { buildRevisionPrompt, type RevisionContext } from "./prompt";

const ctx: RevisionContext = {
  description: "Replace 20 m of paling fence with one gate",
  siteAddress: null,
  org: { name: "Coastal Carpentry", trades: ["carpenter"], finishLevel: "standard", postcode: "3056", gstRegistered: true },
  rateRules: [{ id: "R1", title: "Carpenter", rateCents: 9500, unit: "hour", type: "labour" }],
  instructions: [],
  request: "  Make it 30 m and take out the gate ",
  earlierRequests: ["Add capping"],
  current: {
    title: "Paling fence 20 m",
    summary: "A new fence.",
    scope: ["New 1.8 m fence"],
    assumptions: [],
    exclusions: ["Permits"],
    alternatives: [{ kind: "upgrade", title: "Lap and cap", detail: "About $800 more" }],
    fences: [{ lengthM: 20 }],
    decks: [],
    groups: [
      {
        name: "Posts",
        calculator: true,
        lines: [
          { description: "H4 post 125×75", type: "material", qty: 9, unit: "each", unitCostCents: 3150, rateRuleId: null, priceBookId: "pb-post", notes: null },
        ],
      },
      {
        name: "Permits",
        calculator: false,
        lines: [
          { description: "Council fee", type: "other", qty: 1, unit: "lot", unitCostCents: 25000, rateRuleId: null, priceBookId: null, notes: "Hand price" },
          { description: "Paperwork", type: "labour", qty: 1, unit: "hour", unitCostCents: 9500, rateRuleId: "R1", priceBookId: null, notes: null },
        ],
      },
    ],
  },
};

describe("buildRevisionPrompt", () => {
  it("keeps the generation rules and adds how to revise", () => {
    const { system } = buildRevisionPrompt(ctx);
    expect(system).toContain("Coastal Carpentry");
    expect(system).toContain("You are now revising an estimate");
    expect(system).toMatch(/never copy\s+those lines into "groups"/);
  });

  it("gives the job, earlier changes, the estimate as it stands and the request", () => {
    const { prompt } = buildRevisionPrompt(ctx);
    expect(prompt).toMatch(/^Job description:\nReplace 20 m of paling fence with one gate/);
    expect(prompt).toContain("Changes the tradie has already asked for (all made):\n- Add capping");
    expect(prompt).toContain('Fences (calculator inputs): [{"lengthM":20}]');
    expect(prompt).toContain('Stage "Posts" (built by a calculator)\n- H4 post 125×75 | material | 9 each | $31.50 per each | priceBookId pb-post');
    expect(prompt).toContain('Stage "Permits"\n- Council fee | other | 1 lot | $250.00 per lot | note: Hand price');
    expect(prompt).toContain("- Paperwork | labour | 1 hour | $95.00 per hour | rateRuleId R1");
    expect(prompt).toContain("- upgrade: Lap and cap: About $800 more");
    expect(prompt.endsWith("What the tradie wants changed:\nMake it 30 m and take out the gate")).toBe(true);
  });

  it("says when the calculators' inputs aren't known", () => {
    const { prompt } = buildRevisionPrompt({ ...ctx, earlierRequests: [], current: { ...ctx.current, fences: null, decks: null } });
    expect(prompt).toContain("Calculator inputs: not known");
    expect(buildRevisionPrompt(ctx).system).toMatch(/Other kinds of fence \(Colorbond, brick,\s+pool\) are never in "fences"/);
    expect(prompt).not.toContain("already asked for");
  });
});
