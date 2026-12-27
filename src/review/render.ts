import type { Config } from "../config.js";
import type { SkippedFile } from "../context/filters.js";
import type { ParsedFile } from "../github/diff.js";
import { formatUsage, type Usage } from "../llm/client.js";
import { describeModelError } from "../llm/errors.js";
import { fingerprintMarker, meetsBar, rankFindings, type ReviewedFinding } from "./schema.js";

export const SUMMARY_MARKER = "<!-- ai-review:summary -->";
export const SHA_PREFIX = "ai-review:sha=";

export interface InlineComment {
  path: string;
  line: number;
  side: "RIGHT";
  body: string;
}

const SEVERITY_LABEL: Record<string, string> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  low: "low",
};

/**
 * Everything that marks a finding as reported. The fingerprint is still written
 * and read so comments posted before defect keys existed are recognised.
 */
export function reportedKeys(f: ReviewedFinding): string[] {
  return [...new Set([f.fingerprint, f.defectKey])];
}

function findingBody(f: ReviewedFinding, includeFingerprint: boolean): string {
  const parts = [
    "**" + SEVERITY_LABEL[f.severity] + " / " + f.category + "** - " + f.title,
    "",
    f.body.trim(),
    "",
    "**Fails when:** " + f.failure_scenario.trim(),
  ];

  if (f.suggested_patch !== null && f.suggested_patch.trim().length > 0) {
    parts.push("", "```suggestion", f.suggested_patch.replace(/\n+$/, ""), "```");
  }

  if (includeFingerprint) parts.push("", ...reportedKeys(f).map(fingerprintMarker));
  return parts.join("\n");
}

export interface SplitOptions {
  findings: ReviewedFinding[];
  filesByPath: Map<string, ParsedFile>;
  cfg: Config;
  /** Fingerprints and defect keys this bot has already posted on the PR. */
  alreadyPosted: Set<string>;
}

export interface SplitResult {
  inline: InlineComment[];
  /** Passed the bar but could not be anchored, or exceeded the inline cap. */
  summaryOnly: ReviewedFinding[];
  /** Real but below the configured reporting bar. */
  belowBar: ReviewedFinding[];
  duplicates: ReviewedFinding[];
}

/**
 * Decide where each finding goes.
 *
 * The anchoring rule is the important one: GitHub rejects the entire review if
 * any comment names a line outside the diff, so a finding that cannot be
 * anchored is demoted to the summary rather than risking the whole post.
 */
export function splitFindings(opts: SplitOptions): SplitResult {
  const ranked = rankFindings(opts.findings);
  const inline: InlineComment[] = [];
  const summaryOnly: ReviewedFinding[] = [];
  const belowBar: ReviewedFinding[] = [];
  const duplicates: ReviewedFinding[] = [];
  const seen = new Set<string>();

  for (const f of ranked) {
    if (seen.has(f.fingerprint)) continue;
    seen.add(f.fingerprint);

    if (reportedKeys(f).some((key) => opts.alreadyPosted.has(key))) {
      duplicates.push(f);
      continue;
    }
    if (!meetsBar(f, opts.cfg)) {
      belowBar.push(f);
      continue;
    }

    const file = opts.filesByPath.get(f.file);
    const anchorable = file?.commentableLines.has(f.line) ?? false;

    if (anchorable && inline.length < opts.cfg.maxInlineComments) {
      inline.push({
        path: f.file,
        line: f.line,
        side: "RIGHT",
        body: findingBody(f, true),
      });
    } else {
      summaryOnly.push(f);
    }
  }

  return { inline, summaryOnly, belowBar, duplicates };
}

export interface SummaryOptions {
  split: SplitResult;
  refuted: ReviewedFinding[];
  skipped: SkippedFile[];
  failures: Array<{ paths: string[]; error: string }>;
  usage: Usage;
  models: string[];
  headSha: string;
  filesReviewed: number;
  /**
   * Every fingerprint reported on this PR so far, this run included. Written
   * back into the summary as a hidden ledger so that a finding demoted to the
   * summary on one push is still recognised as a duplicate on the next -- the
   * summary body is rewritten each run, so without the ledger those
   * fingerprints would vanish and the finding would be reported again.
   */
  knownFingerprints: string[];
  dryRun?: boolean;
  /** Optional "Risk" section (quality score + recommendation), placed under the headline. */
  risk?: string;
  /** Set when only some files were looked at again. */
  carried?: Carried;
}

/** What an incremental review took from the one before. */
export interface Carried {
  paths: string[];
  /** Open findings in those files. */
  findings: ReviewedFinding[];
  /** Open findings in changed files that could not be completely reviewed this time. */
  notRechecked?: ReviewedFinding[];
}

function detailsBlock(title: string, body: string): string {
  return ["<details>", "<summary>" + title + "</summary>", "", body, "", "</details>"].join("\n");
}

function findingLine(f: ReviewedFinding): string {
  const conf = Math.round(f.confidence * 100);
  return (
    "- `" +
    f.file +
    ":" +
    String(f.line) +
    "` **" +
    f.severity +
    "/" +
    f.category +
    "** (" +
    String(conf) +
    "%) - " +
    f.title +
    "\n  " +
    f.failure_scenario.trim()
  );
}

function headline(split: SplitResult, filesReviewed: number, carried: number, unchanged: boolean): string {
  const files = `${filesReviewed} reviewed file(s)`;
  const open = split.duplicates.length + carried;
  const still = `${open} finding(s) from an earlier push still apply.`;
  if (filesReviewed === 0 && unchanged) {
    return "Nothing changed since the last review." + (open > 0 ? ` ${still}` : "");
  }
  if (split.inline.length > 0 || split.summaryOnly.length > 0) {
    return `Left ${split.inline.length} inline comment(s) across ${files}.` + (open > 0 ? ` ${still}` : "");
  }
  if (open > 0) return `Nothing new in ${files}. ${still}`;
  return `No blocking issues found in ${files}.`;
}

function scopeSections(carried: Carried, filesReviewed: number): string[] {
  const paths = carried.paths.map((p) => "- `" + p + "`").join("\n");
  const sections = [
    `Re-reviewed ${filesReviewed} file(s) changed since the last review, and carried over ` +
      `${carried.paths.length} unchanged file(s) without reviewing them again.`,
    detailsBlock("Carried over (" + String(carried.paths.length) + ")", paths),
  ];
  return [...sections, ...openSection("Still open in unchanged files", carried.findings)];
}

function openSection(title: string, findings: ReviewedFinding[]): string[] {
  if (findings.length === 0) return [];
  return ["### " + title + "\n\n" + rankFindings(findings).map(findingLine).join("\n")];
}

export function renderSummary(opts: SummaryOptions): string {
  const { split } = opts;
  const sections: string[] = [];

  const carried = opts.carried?.paths.length ? opts.carried : null;
  const notRechecked = opts.carried?.notRechecked ?? [];
  const open = (carried?.findings.length ?? 0) + notRechecked.length;
  sections.push("## AI code review\n\n" + headline(split, opts.filesReviewed, open, carried !== null));

  if (opts.risk) sections.push(opts.risk);
  if (carried) sections.push(...scopeSections(carried, opts.filesReviewed));
  sections.push(...openSection("Open from an earlier review, not checked again", notRechecked));

  if (split.summaryOnly.length > 0) {
    sections.push(
      "### Findings not anchored inline\n\n" +
        "These are on lines outside the diff, or beyond the inline comment cap.\n\n" +
        split.summaryOnly.map(findingLine).join("\n"),
    );
  }

  if (split.duplicates.length > 0) {
    sections.push(
      detailsBlock(
        "Already reported on an earlier push (" + String(split.duplicates.length) + ")",
        split.duplicates.map(findingLine).join("\n"),
      ),
    );
  }

  if (split.belowBar.length > 0) {
    sections.push(
      detailsBlock(
        "Below the reporting bar (" + String(split.belowBar.length) + ")",
        split.belowBar.map(findingLine).join("\n"),
      ),
    );
  }

  if (opts.refuted.length > 0) {
    sections.push(
      detailsBlock(
        "Dropped by verification (" + String(opts.refuted.length) + ")",
        opts.refuted
          .map((f) => findingLine(f) + "\n  _refuted: " + (f.verdict?.reason ?? "") + "_")
          .join("\n"),
      ),
    );
  }

  if (opts.skipped.length > 0) {
    sections.push(
      detailsBlock(
        "Files not reviewed (" + String(opts.skipped.length) + ")",
        opts.skipped.map((s) => "- `" + s.path + "` - " + s.reason).join("\n"),
      ),
    );
  }

  if (opts.failures.length > 0) {
    sections.push(
      "### Review errors\n\n" +
        opts.failures
          // The provider's own words can name the account; the log has them.
          .map((f) => "- `" + f.paths.join("`, `") + "` - " + describeModelError(f.error))
          .join("\n"),
    );
  }

  const footer = [
    "---",
    "",
    "Models: " + (opts.models.length > 0 ? opts.models.join(", ") : "n/a") + "  ",
    "Usage: " + formatUsage(opts.usage) + "  ",
    "Reviewed through `" + opts.headSha.slice(0, 7) + "`",
  ];
  if (opts.dryRun) footer.push("", "_(dry run - nothing was posted)_");
  footer.push("", SUMMARY_MARKER, "<!-- " + SHA_PREFIX + opts.headSha + " -->");
  for (const fp of [...new Set(opts.knownFingerprints)].sort()) {
    footer.push(fingerprintMarker(fp));
  }

  sections.push(footer.join("\n"));
  return sections.join("\n\n");
}
