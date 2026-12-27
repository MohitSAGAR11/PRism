import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CATEGORIES, SEVERITIES, type Config } from "../config.js";
import { renderHunksForPrompt, type ParsedFile } from "../github/diff.js";
import { estimateTokens } from "../util/tokens.js";
import { buildReviewSystemPrompt, buildVerifySystemPrompt } from "./prompt.js";
import { reportedKeys } from "./render.js";
import type { Finding, ReviewedFinding } from "./schema.js";

/**
 * What one review leaves behind for the next, so a later push only pays for the
 * files it changed. It travels in the summary comment as a hidden marker.
 */

/** Raise when the request templates or the finding schema change what a review would say. */
const STATE_VERSION = 1;
export const STATE_PREFIX = "ai-review:state=";
/** A comment holds 65,536 characters, and the state is not what it is for. */
const MAX_STATE_CHARS = 30_000;
const MAX_TEXT = 600;

const StoredFindingSchema = z.object({
  file: z.string(),
  line: z.number().int(),
  category: z.enum(CATEGORIES),
  severity: z.enum(SEVERITIES),
  confidence: z.number().min(0).max(1),
  title: z.string(),
  failure_scenario: z.string(),
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  defectKey: z.string().regex(/^[0-9a-f]{16}$/),
});

const StateSchema = z.object({
  fingerprint: z.string(),
  /** Path and content key of every file that has been reviewed as it stands. */
  files: z.array(z.tuple([z.string(), z.string()])),
  findings: z.array(StoredFindingSchema),
});

export type ReviewState = z.infer<typeof StateSchema>;
export type StoredFinding = z.infer<typeof StoredFindingSchema>;

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Everything besides the files that decides what a review says. */
export function reviewFingerprint(cfg: Config, baseUrl: string, conventions: string): string {
  const settings = Object.entries(cfg).sort(([a], [b]) => a.localeCompare(b));
  const prompts = [buildReviewSystemPrompt(cfg, conventions), buildVerifySystemPrompt(conventions)];
  return hash(JSON.stringify([STATE_VERSION, baseUrl, settings, prompts]));
}

/**
 * The blob, plus the diff: a pull request moved to another base keeps the blob
 * but shows lines nobody has reviewed. Null when GitHub gave no blob.
 */
function contentKey(file: ParsedFile): string | null {
  return file.sha ? `${file.sha}.${hash(renderHunksForPrompt(file))}` : null;
}

/** Split the files into those to review and those already reviewed as they stand. */
function splitByState(
  files: ParsedFile[],
  state: ReviewState | null,
): { changed: ParsedFile[]; unchanged: ParsedFile[] } {
  const known = new Map(state?.files ?? []);
  const changed: ParsedFile[] = [];
  const unchanged: ParsedFile[] = [];
  for (const file of files) {
    const key = contentKey(file);
    (key !== null && known.get(file.path) === key ? unchanged : changed).push(file);
  }
  return { changed, unchanged };
}

export interface CarryOver {
  changed: ParsedFile[];
  unchanged: ParsedFile[];
  /** Open findings in the unchanged files. */
  findings: ReviewedFinding[];
}

/** What can be taken from an earlier review, which is nothing unless it was made the same way. */
export function carryOver(
  files: ParsedFile[],
  previous: ReviewState | null,
  fingerprint: string,
): CarryOver {
  const usable = previous?.fingerprint === fingerprint ? previous : null;
  const { changed, unchanged } = splitByState(files, usable);
  const paths = new Set(unchanged.map((f) => f.path));
  const findings = (usable?.findings ?? []).filter((f) => paths.has(f.file)).map(restoreFinding);
  return { changed, unchanged, findings };
}

/** A stored finding as the rest of the pipeline knows one. */
function restoreFinding(stored: StoredFinding): ReviewedFinding {
  return { ...stored, body: "", suggested_patch: null };
}

function storeFinding(f: ReviewedFinding): StoredFinding {
  return {
    file: f.file,
    line: f.line,
    category: f.category,
    severity: f.severity,
    confidence: f.confidence,
    title: f.title.slice(0, MAX_TEXT),
    failure_scenario: f.failure_scenario.slice(0, MAX_TEXT),
    fingerprint: f.fingerprint,
    defectKey: f.defectKey,
  };
}

/**
 * Findings an earlier review left open in files that were due again and did not
 * get a complete review: a failed call, a failed check, the file cap. What this
 * run found or refuted for itself is not repeated.
 */
export function stillOpen(
  previous: ReviewState | null,
  notReviewed: ParsedFile[],
  decided: ReviewedFinding[],
): ReviewedFinding[] {
  const paths = new Set(notReviewed.map((f) => f.path));
  const known = new Set(decided.flatMap(reportedKeys));
  return (previous?.findings ?? [])
    .filter((f) => paths.has(f.file) && !known.has(f.fingerprint) && !known.has(f.defectKey))
    .map(restoreFinding);
}

export function buildState(opts: {
  fingerprint: string;
  /** Carried over, plus those reviewed in full this time. */
  files: ParsedFile[];
  /** Due again but not completely reviewed: not recorded, but their findings are. */
  pending: ParsedFile[];
  findings: ReviewedFinding[];
}): ReviewState {
  const files = opts.files.flatMap((f): Array<[string, string]> => {
    const key = contentKey(f);
    return key === null ? [] : [[f.path, key]];
  });
  const paths = new Set([...files.map(([path]) => path), ...opts.pending.map((f) => f.path)]);
  return {
    fingerprint: opts.fingerprint,
    files,
    findings: opts.findings.filter((f) => paths.has(f.file)).map(storeFinding),
  };
}

/**
 * What signs a record and ties it to one pull request. The model key is the one
 * secret every mode has that a pull request's author and other workflows lack.
 */
export interface Seal {
  key: string;
  repository: string;
  pull: number;
}

const SIGNATURE_LABEL = "prism-review-state";
/** Anything shorter is a placeholder for a local server, such as "ollama", and keeps no secret. */
const MIN_KEY_CHARS = 16;

/** Null when the key cannot sign: no record is then written or believed. */
export function sealFor(apiKey: string, repository: string, pull: number): Seal | null {
  return apiKey.length < MIN_KEY_CHARS ? null : { key: apiKey, repository: repository.toLowerCase(), pull };
}

function sign(data: string, seal: Seal): string {
  const message = JSON.stringify([SIGNATURE_LABEL, seal.repository, seal.pull, data]);
  return createHmac("sha256", seal.key).update(message).digest("hex");
}

/** The hidden marker, or "" when it would not fit: the next run then reviews everything. */
export function encodeState(state: ReviewState, seal: Seal): string {
  const data = Buffer.from(JSON.stringify(state)).toString("base64url");
  return data.length > MAX_STATE_CHARS ? "" : `<!-- ${STATE_PREFIX}${data}.${sign(data, seal)} -->`;
}

/**
 * Only a signed marker that ends the comment counts. Everything above it can
 * quote the pull request, and so its author.
 */
export function parseState(body: string, seal: Seal): ReviewState | null {
  const marker = new RegExp(`<!-- ${STATE_PREFIX}([A-Za-z0-9_-]+)\\.([0-9a-f]{64}) -->\\s*$`).exec(body);
  const [, data, signature] = marker ?? [];
  if (!data || !signature || data.length > MAX_STATE_CHARS) return null;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(data, seal)))) return null;
  try {
    return StateSchema.parse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

const BACKGROUND_SHARE = 0.2;
const MAX_BACKGROUND_TOKENS = 8_000;

const directoryOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

/** As many whole diffs as fit the share of the budget that background may take. */
function packDiffs(files: ParsedFile[], budget: number): { shown: string[]; omitted: string[] } {
  let left = Math.min(MAX_BACKGROUND_TOKENS, Math.floor(budget * BACKGROUND_SHARE));
  const shown: string[] = [];
  const omitted: string[] = [];
  for (const file of files) {
    const block = `<diff path="${file.path}">\n${renderHunksForPrompt(file)}\n</diff>`;
    const tokens = estimateTokens(block);
    if (tokens > left) omitted.push(file.path);
    else {
      shown.push(block);
      left -= tokens;
    }
  }
  return { shown, omitted };
}

/**
 * The diffs of the files not being reviewed again, so that a change which breaks
 * one of them can still be seen. Neighbours of the changed files come first.
 */
export function renderBackground(unchanged: ParsedFile[], changed: ParsedFile[], budget: number): string {
  if (unchanged.length === 0 || changed.length === 0) return "";
  const near = new Set(changed.map((f) => directoryOf(f.path)));
  const ordered = [...unchanged].sort(
    (a, b) => Number(near.has(directoryOf(b.path))) - Number(near.has(directoryOf(a.path))),
  );
  const { shown, omitted } = packDiffs(ordered, budget);

  return [
    "<already_reviewed>",
    "Other files in this pull request, reviewed earlier and unchanged since. They are",
    "background only. Do not report on them; if a change under review breaks one of",
    "them, report it on the changed line that does, and name that file by its path",
    "in the finding's body.",
    ...shown,
    ...(omitted.length > 0 ? ["Diffs left out for size: " + omitted.join(", ")] : []),
    "</already_reviewed>",
  ].join("\n");
}

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Whether `text` holds `name` as a whole, and not as part of a longer path or word. */
function mentions(text: string, name: string, before: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![${before}])${escaped}(?![\\w-]|\\.\\w)`).test(text);
}

/**
 * The diffs of the unchanged files a finding names, for the verifier to check
 * its claim against. A file name counts when only one of them has it. Most
 * findings name none, so most verify calls carry nothing extra.
 */
export function renderNamed(unchanged: ParsedFile[], finding: Finding, budget: number): string {
  const text = [finding.title, finding.body, finding.failure_scenario].join("\n");
  const names = unchanged.map((f) => fileName(f.path));
  const named = unchanged.filter((file) => {
    const name = fileName(file.path);
    const unique = names.indexOf(name) === names.lastIndexOf(name);
    return mentions(text, file.path, "\\w-") || (unique && mentions(text, name, "\\w./-"));
  });
  const { shown } = packDiffs(named, budget);
  if (shown.length === 0) return "";
  return ["Diffs of other files in this pull request that the finding names:", ...shown].join("\n");
}

/**
 * Whether a GitHub Action run was asked to look at everything again. Only the
 * ordinary pull request events are incremental: a re-run, a reopen, or any other
 * trigger is somebody asking.
 */
export function wantsFullReview(eventName: string, action: string | undefined, runAttempt: number): boolean {
  const ordinary = eventName === "pull_request" || eventName === "pull_request_target";
  return !ordinary || action === "reopened" || runAttempt > 1;
}
