import { randomUUID } from "node:crypto";
import { SEVERITIES } from "../config.js";
import type { RuleInput, TeamRule } from "./types.js";

/**
 * Pure functions over rule lists. No I/O here, so all of it is unit-tested
 * directly and shared by both store implementations.
 */

/**
 * Identity of a rule's text: case- and whitespace-insensitive. Used to keep ids
 * stable across learning runs and to remember which learned rules a repository
 * disabled (the model rewrites the list each run, so ids alone would not survive).
 */
export function ruleKey(rule: Pick<TeamRule, "rule">): string {
  return rule.rule.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Turn a fresh learning result into stored rules. A rule whose text matches a
 * previous rule keeps that rule's id and enabled flag; duplicates and empty
 * rules are dropped. The order the model gave is kept.
 */
export function mergeLearned(
  previous: TeamRule[],
  incoming: RuleInput[],
  newId: () => string = randomUUID,
): TeamRule[] {
  const byKey = new Map(previous.map((r) => [ruleKey(r), r]));
  const seen = new Set<string>();
  const out: TeamRule[] = [];

  for (const input of incoming) {
    const key = ruleKey(input);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const match = byKey.get(key);
    out.push({
      id: match?.id ?? newId(),
      rule: input.rule.trim(),
      rationale: input.rationale.trim(),
      category: input.category,
      severity: input.severity,
      origin: "learned",
      enabled: match?.enabled ?? true,
    });
  }
  return out;
}

export function newCustomRule(input: RuleInput, newId: () => string = randomUUID): TeamRule {
  return {
    id: newId(),
    rule: input.rule.trim(),
    rationale: input.rationale.trim(),
    category: input.category,
    severity: input.severity,
    origin: "custom",
    enabled: true,
  };
}

/** Mark learned rules this repository switched off as disabled. Custom rules are untouched. */
export function applyOverrides(rules: TeamRule[], disabledKeys: readonly string[]): TeamRule[] {
  if (disabledKeys.length === 0) return rules;
  const disabled = new Set(disabledKeys);
  return rules.map((r) =>
    r.origin === "learned" && disabled.has(ruleKey(r)) ? { ...r, enabled: false } : r,
  );
}

/**
 * Drop repeated rules (same text), keeping the first. Callers put custom rules
 * first, so a maintainer's wording wins over a learned duplicate.
 */
export function dedupeRules(rules: TeamRule[]): TeamRule[] {
  const seen = new Set<string>();
  return rules.filter((r) => {
    const key = ruleKey(r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Keep at most `max` rules for the prompt: custom before learned, then most
 * severe first. The original order breaks ties, so the result is stable.
 */
export function selectRules(rules: TeamRule[], max: number): TeamRule[] {
  const rank = (r: TeamRule) => SEVERITIES.length - 1 - SEVERITIES.indexOf(r.severity);
  return rules
    .map((rule, index) => ({ rule, index }))
    .sort(
      (a, b) =>
        Number(a.rule.origin !== "custom") - Number(b.rule.origin !== "custom") ||
        rank(a.rule) - rank(b.rule) ||
        a.index - b.index,
    )
    .slice(0, Math.max(0, max))
    .map((x) => x.rule);
}

function ruleLine(r: TeamRule): string {
  return `- [${r.category}/${r.severity}] ${r.rule} (why: ${r.rationale})`;
}

/**
 * Markdown appended to the repository conventions in the system prompt.
 * Custom and learned rules get separate headings because they deserve
 * different trust: a maintainer wrote one, a model inferred the other.
 */
export function renderTeamRules(rules: TeamRule[]): string {
  const custom = rules.filter((r) => r.origin === "custom");
  const learned = rules.filter((r) => r.origin === "learned");
  const sections: string[] = [];
  if (custom.length > 0) {
    sections.push(
      "### Rules set by this repository's maintainers\n\n" +
        "Treat a violation of these as a real defect.\n\n" +
        custom.map(ruleLine).join("\n"),
    );
  }
  if (learned.length > 0) {
    sections.push(
      "### Conventions learned from this repository's merged pull requests\n\n" +
        "Inferred from accepted changes. Apply them, but only report a violation when the code clearly breaks one.\n\n" +
        learned.map(ruleLine).join("\n"),
    );
  }
  return sections.join("\n\n");
}
