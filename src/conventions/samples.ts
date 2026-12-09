import { shouldSkip } from "../context/filters.js";
import type { GitHubClient, RepoRef } from "../github/client.js";
import { parseFile } from "../github/diff.js";

/**
 * Reading a repository's recent merged pull requests: the raw material for
 * learning conventions. Split in two on purpose:
 *
 *   listRecentMerged  one API call. Enough to tell whether anything merged
 *                     since the last run, so a quiet repository costs one
 *                     request and no model call.
 *   buildSamples      one call per pull request, only when learning will run.
 */

export const LEARNING_LIMITS = {
  /** Merged PRs sampled per run. */
  maxPulls: 10,
  /** Closed PRs scanned to find them (GitHub has no "merged" filter). */
  scanPulls: 50,
  /** Characters of diff kept per PR, so one huge PR cannot crowd out the rest. */
  maxCharsPerPull: 2_500,
  /** Total characters sent to the model. ~3k tokens. */
  maxTotalChars: 12_000,
};

export interface MergedPull {
  number: number;
  title: string;
}

export async function listRecentMerged(gh: GitHubClient, ref: RepoRef, max = LEARNING_LIMITS.maxPulls): Promise<MergedPull[]> {
  const { data } = await gh.pulls.list({
    ...ref,
    state: "closed",
    sort: "updated",
    direction: "desc",
    per_page: LEARNING_LIMITS.scanPulls,
  });
  return data
    .filter((p) => p.merged_at !== null)
    .slice(0, max)
    .map((p) => ({ number: p.number, title: p.title }));
}

/** Sorted ascending: the identity of "which PRs were sampled". */
export function pullNumbers(pulls: MergedPull[]): number[] {
  return pulls.map((p) => p.number).sort((a, b) => a - b);
}

export interface PullFile {
  filename: string;
  status: string;
  patch?: string;
}

/**
 * One PR as model input: title, then the diffs of files worth reading.
 * Lockfiles, generated and binary files are dropped with the same rules the
 * reviewer uses, then the text is cut at `maxChars` on a line boundary.
 */
export function formatSample(pull: MergedPull, files: PullFile[], maxChars: number): string {
  const diffs = files
    .filter((f) => f.patch && !shouldSkip(parseFile(f), []).skip)
    .map((f) => `--- ${f.filename} ---\n${f.patch}`)
    .join("\n\n");
  const text = `PR #${pull.number}: ${pull.title}\n${diffs}`;
  if (text.length <= maxChars) return text;
  const cut = text.lastIndexOf("\n", maxChars);
  return text.slice(0, cut > 0 ? cut : maxChars) + "\n... [truncated]";
}

export async function buildSamples(gh: GitHubClient, ref: RepoRef, pulls: MergedPull[]): Promise<string[]> {
  const samples: string[] = [];
  let used = 0;
  for (const pull of pulls) {
    const remaining = LEARNING_LIMITS.maxTotalChars - used;
    if (remaining < 200) break;
    const files = await gh.paginate(gh.pulls.listFiles, { ...ref, pull_number: pull.number, per_page: 100 });
    const sample = formatSample(
      pull,
      files.map((f) => ({ filename: f.filename, status: f.status, ...(f.patch ? { patch: f.patch } : {}) })),
      Math.min(LEARNING_LIMITS.maxCharsPerPull, remaining),
    );
    samples.push(sample);
    used += sample.length;
  }
  return samples;
}
