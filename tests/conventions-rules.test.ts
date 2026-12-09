import { describe, expect, it } from "vitest";
import {
  applyOverrides,
  dedupeRules,
  mergeLearned,
  renderTeamRules,
  ruleKey,
  selectRules,
} from "../src/conventions/rules.js";
import { installationScope, parseRepoName, publicScope, sourceScope } from "../src/conventions/scopes.js";
import type { RuleInput, TeamRule } from "../src/conventions/types.js";

const input = (rule: string, over: Partial<RuleInput> = {}): RuleInput => ({
  rule,
  rationale: "seen in #1 and #2",
  category: "style",
  severity: "low",
  ...over,
});

const rule = (text: string, over: Partial<TeamRule> = {}): TeamRule => ({
  id: text,
  rule: text,
  rationale: "r",
  category: "style",
  severity: "low",
  origin: "learned",
  enabled: true,
  ...over,
});

let counter = 0;
const ids = () => `id-${++counter}`;

describe("ruleKey", () => {
  it("ignores case and whitespace differences", () => {
    expect(ruleKey({ rule: "  Use  Early\nReturns " })).toBe(ruleKey({ rule: "use early returns" }));
  });
});

describe("mergeLearned", () => {
  it("keeps id and enabled flag of a rule the model produced again", () => {
    const previous = [rule("Use early returns", { id: "keep-me", enabled: false })];
    const merged = mergeLearned(previous, [input("use  early returns"), input("Log with context")], ids);
    expect(merged[0]).toMatchObject({ id: "keep-me", enabled: false, origin: "learned" });
    expect(merged[1]?.id).toMatch(/^id-/);
    expect(merged[1]?.enabled).toBe(true);
  });

  it("drops empty and duplicate rules", () => {
    const merged = mergeLearned([], [input("A"), input(" a "), input("   ")], ids);
    expect(merged.map((r) => r.rule)).toEqual(["A"]);
  });
});

describe("applyOverrides", () => {
  it("disables matching learned rules only", () => {
    const rules = [rule("Use early returns"), rule("Use early returns", { origin: "custom", id: "c" })];
    const out = applyOverrides(rules, [ruleKey({ rule: "use early returns" })]);
    expect(out.map((r) => r.enabled)).toEqual([false, true]);
    expect(rules[0]?.enabled).toBe(true); // input not mutated
  });
});

describe("dedupeRules / selectRules", () => {
  it("keeps the first copy of a rule", () => {
    const out = dedupeRules([rule("X", { origin: "custom", id: "1" }), rule("x", { id: "2" })]);
    expect(out.map((r) => r.id)).toEqual(["1"]);
  });

  it("puts custom rules first, then most severe, and caps the count", () => {
    const rules = [
      rule("low learned"),
      rule("critical learned", { severity: "critical" }),
      rule("low custom", { origin: "custom" }),
      rule("high learned", { severity: "high" }),
    ];
    expect(selectRules(rules, 3).map((r) => r.rule)).toEqual(["low custom", "critical learned", "high learned"]);
    expect(selectRules(rules, 0)).toEqual([]);
  });
});

describe("renderTeamRules", () => {
  it("renders custom and learned rules under separate headings", () => {
    const text = renderTeamRules([rule("Learned one"), rule("Custom one", { origin: "custom", severity: "high" })]);
    expect(text).toContain("### Rules set by this repository's maintainers");
    expect(text).toContain("- [style/high] Custom one");
    expect(text.indexOf("maintainers")).toBeLessThan(text.indexOf("Conventions learned"));
  });

  it("is empty when there are no rules", () => {
    expect(renderTeamRules([])).toBe("");
  });
});

describe("scopes", () => {
  it("lowercases so casing never splits a repository's rules", () => {
    expect(installationScope(5, "Octo/App")).toBe("installation:5:octo/app");
    expect(publicScope("Redis/Redis")).toBe("public:redis/redis");
    expect(sourceScope(5, { repository: "A/B", visibility: "public" })).toBe("public:a/b");
    expect(sourceScope(5, { repository: "A/B", visibility: "installation" })).toBe("installation:5:a/b");
  });

  it.each([
    ["octo/app", "octo/app"],
    ["https://github.com/Octo/App", "Octo/App"],
    ["github.com/octo/app.git", "octo/app"],
    ["https://github.com/octo/app/", "octo/app"],
  ])("parses %s", (raw, expected) => {
    expect(parseRepoName(raw)).toBe(expected);
  });

  it.each(["", "octo", "octo/app/extra", "-bad/app", "octo/..", "https://gitlab.com/a/b", 42])("rejects %s", (raw) => {
    expect(parseRepoName(raw)).toBeNull();
  });
});
