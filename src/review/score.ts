import type { Severity } from "../config.js";
import { clampConfidence, type Finding } from "./schema.js";

/**
 * A quality score and a merge recommendation for the summary comment.
 *
 * PRHawk asks the model for both. Here they are computed from the findings
 * that survived verification, for three reasons: the number is reproducible
 * (same findings, same score), it cannot contradict the findings next to it,
 * and it costs nothing. The review is still posted as COMMENT: the
 * recommendation is advice for a human, never an approval or a block.
 */

/** Points one finding costs at full confidence. */
const PENALTY: Record<Severity, number> = { critical: 40, high: 20, medium: 8, low: 2 };

export function qualityScore(findings: Finding[]): number {
  const penalty = findings.reduce((sum, f) => sum + PENALTY[f.severity] * clampConfidence(f.confidence), 0);
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

export type Recommendation = "fix-before-merge" | "worth-a-look" | "no-blocking-issues";

export function recommendation(findings: Finding[]): Recommendation {
  if (findings.some((f) => f.severity === "critical" || f.severity === "high")) return "fix-before-merge";
  if (findings.some((f) => f.severity === "medium")) return "worth-a-look";
  return "no-blocking-issues";
}

const LABEL: Record<Recommendation, string> = {
  "fix-before-merge": "Fix before merging",
  "worth-a-look": "Worth a look before merging",
  "no-blocking-issues": "No blocking issues",
};

/**
 * `findings` = every surviving finding that meets the reporting bar, including
 * ones already reported on an earlier push: the score describes the code as it
 * stands, not what is new in this comment.
 */
export function renderRiskSection(findings: Finding[]): string {
  const bySeverity = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const counts = (["critical", "high", "medium", "low"] as const)
    .map((s) => `${bySeverity(s)} ${s}`)
    .join(" · ");
  const top = [...findings]
    .filter((f) => f.severity === "critical" || f.severity === "high")
    .slice(0, 3)
    .map((f) => `- \`${f.file}:${f.line}\` ${f.title}`);
  return [
    "### Risk",
    "",
    `**Quality score:** ${qualityScore(findings)}/100 · **Recommendation:** ${LABEL[recommendation(findings)]}`,
    "",
    `Findings: ${counts}`,
    ...(top.length > 0 ? ["", "Highest-risk changes:", ...top] : []),
  ].join("\n");
}
