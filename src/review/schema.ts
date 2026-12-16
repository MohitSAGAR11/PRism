import { createHash } from "node:crypto";
import { z } from "zod";
import { CATEGORIES, SEVERITIES, type Category, type Severity } from "../config.js";
import { normalizedLineContent, type ParsedFile } from "../github/diff.js";

/**
 * Note the deliberate absence of `.optional()` and of numeric min/max: strict
 * JSON-schema mode on several providers requires every property to be present
 * and rejects range keywords, so nullability and clamping are handled here
 * rather than in the schema sent over the wire.
 */
export const FindingSchema = z
  .object({
    file: z.string(),
    line: z.number().int(),
    category: z.enum(CATEGORIES),
    severity: z.enum(SEVERITIES),
    confidence: z.number(),
    title: z.string(),
    body: z.string(),
    failure_scenario: z.string(),
    suggested_patch: z.string().nullable(),
  })
  .strict();

export type Finding = z.infer<typeof FindingSchema>;

export const FindingsResponseSchema = z.object({ findings: z.array(FindingSchema) }).strict();

/**
 * What the verifier is asked for. Models write the fields in this order, so
 * `reason` comes first: a conclusion written before its reasoning can
 * contradict it. The conclusion is spelled out rather than a `refuted` boolean,
 * because one model answered "the finding is correct" with `refuted: true` and
 * a real bug was dropped.
 */
export const VerdictResponseSchema = z
  .object({
    reason: z.string(),
    conclusion: z.enum(["finding_is_correct", "finding_is_wrong"]),
    corrected_severity: z.enum(SEVERITIES).nullable(),
    corrected_confidence: z.number().nullable(),
  })
  .strict();

export interface Verdict {
  refuted: boolean;
  reason: string;
  corrected_severity: Severity | null;
  corrected_confidence: number | null;
}

export function toVerdict({ conclusion, ...rest }: z.infer<typeof VerdictResponseSchema>): Verdict {
  return { ...rest, refuted: conclusion === "finding_is_wrong" };
}

export interface ReviewedFinding extends Finding {
  /** Identifies this finding within one run. */
  fingerprint: string;
  /** Recognises the same defect on a later push, however it is worded. */
  defectKey: string;
  verdict?: Verdict;
}

export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function shortHash(parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

/**
 * Identity of a finding within one run, its title included, so two different
 * defects on the same line stay two findings.
 *
 * Like `defectKey`, it is keyed on the normalized content of the cited line
 * rather than its number: inserting code above a defect does not resurrect a
 * comment the bot already posted, while editing that line does.
 */
export function fingerprint(finding: Finding, file: ParsedFile | undefined): string {
  const code = file ? normalizedLineContent(file, finding.line) : "";
  return shortHash([finding.file, code, finding.category, finding.title.trim().toLowerCase()]);
}

/** Models call the same defect a bug on one run and an edge case on the next. */
function defectKind(category: Category): string {
  return category === "bug" || category === "edge-case" ? "correctness" : category;
}

/**
 * Identity of a defect across pushes. The title is left out because the model
 * rewords it from one run to the next, and every rewording was posted again.
 *
 * Without the title, the cited line has to name one place in the file. A line
 * outside the diff, or one that appears more than once, such as `return null;`,
 * does not, so those keep the stricter fingerprint.
 */
export function defectKey(finding: Finding, file: ParsedFile | undefined): string {
  const code = file ? normalizedLineContent(file, finding.line) : "";
  const places = file && code ? [...file.lineContent.keys()].filter((n) => normalizedLineContent(file, n) === code) : [];
  if (places.length !== 1) return fingerprint(finding, file);
  return shortHash(["defect", finding.file, code, defectKind(finding.category)]);
}

export const FINGERPRINT_PREFIX = "ai-review:fp=";

export function fingerprintMarker(fp: string): string {
  return "<!-- " + FINGERPRINT_PREFIX + fp + " -->";
}

export function extractFingerprints(body: string): string[] {
  const out: string[] = [];
  const re = new RegExp(FINGERPRINT_PREFIX + "([0-9a-f]{16})", "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) out.push(m[1]!);
  return out;
}

export interface FindingFilterOptions {
  severityThreshold: Severity;
  minConfidence: number;
  focus: Category[];
}

export function meetsBar(finding: Finding, opts: FindingFilterOptions): boolean {
  const rank = SEVERITIES.indexOf(finding.severity);
  const threshold = SEVERITIES.indexOf(opts.severityThreshold);
  if (rank < threshold) return false;
  if (clampConfidence(finding.confidence) < opts.minConfidence) return false;
  return true;
}

/** Highest severity first, then most confident, then by location for stability. */
export function rankFindings<T extends Finding>(findings: T[]): T[] {
  return [...findings].sort((a, b) => {
    const sev = SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity);
    if (sev !== 0) return sev;
    const conf = clampConfidence(b.confidence) - clampConfidence(a.confidence);
    if (conf !== 0) return conf;
    return a.file.localeCompare(b.file) || a.line - b.line;
  });
}
