import { describe, expect, it } from "vitest";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import { ruleKey } from "../src/conventions/rules.js";
import { installationScope } from "../src/conventions/scopes.js";
import { effectiveRules, loadRuleView, teamRulesForReview } from "../src/conventions/team-rules.js";
import type { RuleInput } from "../src/conventions/types.js";
import { buildVerifySystemPrompt } from "../src/review/prompt.js";
import { qualityScore, recommendation, renderRiskSection } from "../src/review/score.js";
import type { Finding } from "../src/review/schema.js";

const input = (rule: string, over: Partial<RuleInput> = {}): RuleInput => ({
  rule,
  rationale: "evidence",
  category: "style",
  severity: "low",
  ...over,
});

async function seeded() {
  const store = new MemoryConventionStore();
  const own = installationScope(1, "o/app");
  await store.saveLearned(own, [input("Own learned"), input("Shared rule")], [1]);
  await store.addCustom(own, input("Custom rule", { severity: "high" }));
  await store.saveLearned(installationScope(1, "redis/redis"), [input("Source rule"), input("shared  RULE")], [1]);
  await store.saveSources(1, "o/app", [{ repository: "redis/redis", visibility: "public" }]);
  return store;
}

describe("team rules for a repository", () => {
  it("combines custom, own learned and source rules, de-duplicated", async () => {
    const store = await seeded();
    const view = await loadRuleView(store, 1, "o/app");
    expect(view.sources[0]?.rules).toHaveLength(2);
    expect(effectiveRules(view).map((r) => r.rule)).toEqual(["Custom rule", "Own learned", "Shared rule", "Source rule"]);
  });

  it("leaves out learned rules the repository disabled, even from a source", async () => {
    const store = await seeded();
    await store.setRuleDisabled(1, "o/app", ruleKey({ rule: "Source rule" }), true);
    const view = await loadRuleView(store, 1, "o/app");
    expect(view.sources[0]?.rules.find((r) => r.rule === "Source rule")?.enabled).toBe(false);
    expect(effectiveRules(view).map((r) => r.rule)).not.toContain("Source rule");
    // Another account borrowing from the same public repository learns its own
    // rules: one account's model must not write what another's reviews follow.
    await store.saveSources(2, "x/y", [{ repository: "redis/redis", visibility: "public" }]);
    expect(effectiveRules(await loadRuleView(store, 2, "x/y"))).toEqual([]);
  });

  it("renders a capped, prioritised prompt section", async () => {
    const store = await seeded();
    const text = await teamRulesForReview(store, 1, "o/app", 2);
    expect(text).toContain("Custom rule");
    expect(text.match(/^- \[/gm)).toHaveLength(2);
  });

  it("is empty for a repository with no rules", async () => {
    expect(await teamRulesForReview(new MemoryConventionStore(), 1, "new/repo", 40)).toBe("");
  });
});

const finding = (severity: Finding["severity"], confidence = 1): Finding => ({
  file: "src/a.ts",
  line: 3,
  category: "bug",
  severity,
  confidence,
  title: `${severity} thing`,
  body: "b",
  failure_scenario: "f",
  suggested_patch: null,
});

describe("risk score", () => {
  it("is 100 with no findings and drops with severity and confidence", () => {
    expect(qualityScore([])).toBe(100);
    expect(qualityScore([finding("high")])).toBe(80);
    expect(qualityScore([finding("high", 0.5)])).toBe(90);
    expect(qualityScore([finding("critical"), finding("critical"), finding("critical")])).toBe(0);
  });

  it("recommends by the worst severity", () => {
    expect(recommendation([finding("low")])).toBe("no-blocking-issues");
    expect(recommendation([finding("medium"), finding("low")])).toBe("worth-a-look");
    expect(recommendation([finding("high")])).toBe("fix-before-merge");
  });

  it("renders counts and the highest-risk changes", () => {
    const text = renderRiskSection([finding("high"), finding("low")]);
    expect(text).toContain("**Quality score:** 78/100");
    expect(text).toContain("Fix before merging");
    expect(text).toContain("0 critical · 1 high · 0 medium · 1 low");
    expect(text).toContain("`src/a.ts:3` high thing");
  });
});

describe("buildVerifySystemPrompt", () => {
  it("is unchanged without conventions and includes them when given", () => {
    const plain = buildVerifySystemPrompt();
    expect(buildVerifySystemPrompt("")).toBe(plain);
    const withRules = buildVerifySystemPrompt("- [style/low] Use early returns");
    expect(withRules.startsWith(plain)).toBe(true);
    expect(withRules).toContain("not a preference");
    expect(withRules).toContain("Use early returns");
  });
});
