import { describeModelError, ModelUnavailableError } from "../llm/errors.js";
import type { GitHubClient, RepoRef } from "./client.js";

/**
 * When a review fails after GitHub got its 202, the PR author would otherwise
 * see nothing at all. So the failure is posted on the PR, as one comment that
 * is *updated* on each failing push (not a new comment per push, which is what
 * PRHawk does), and deleted once a review succeeds.
 */
export const FAILURE_MARKER = "<!-- ai-review:failure -->";

async function findFailureComment(gh: GitHubClient, ref: RepoRef, pull: number): Promise<number | null> {
  const comments = await gh.paginate(gh.issues.listComments, { ...ref, issue_number: pull, per_page: 100 });
  const mine = comments.find((c) => (c.body ?? "").includes(FAILURE_MARKER));
  return mine ? mine.id : null;
}

const RETRY_ADVICE =
  "Push a new commit to retry. If this keeps happening, check the API key and models in PRism's settings.";

export function failureBody(headSha: string, reason: string, advice = RETRY_ADVICE): string {
  return [
    FAILURE_MARKER,
    "## AI code review could not run",
    "",
    `The review of \`${headSha.slice(0, 7)}\` did not complete: ${reason}`,
    "",
    advice,
  ].join("\n");
}

/** The App is installed, but nobody has given it an API key yet. */
export function setupBody(installationId: number, publicUrl?: string): string {
  const addKey = publicUrl
    ? `[Add an API key](${publicUrl}/setup?installation_id=${installationId})`
    : "Add an API key on PRism's setup page";
  return [
    FAILURE_MARKER,
    "## PRism needs an API key",
    "",
    `PRism is installed here but has no model to review with. ${addKey} and choose your models, ` +
      "then push a commit to get a review.",
    "",
    "This takes someone who administers every repository PRism is installed on.",
  ].join("\n");
}

export function reportFailure(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  headSha: string,
  reason: string,
  advice?: string,
): Promise<void> {
  return putStatusComment(gh, ref, pull, failureBody(headSha, reason, advice));
}

/** Create the one status comment, or update it in place. */
export async function putStatusComment(gh: GitHubClient, ref: RepoRef, pull: number, body: string): Promise<void> {
  const existing = await findFailureComment(gh, ref, pull);
  if (existing) {
    await gh.issues.updateComment({ ...ref, comment_id: existing, body });
  } else {
    await gh.issues.createComment({ ...ref, issue_number: pull, body });
  }
}

export async function clearFailure(gh: GitHubClient, ref: RepoRef, pull: number): Promise<void> {
  const existing = await findFailureComment(gh, ref, pull);
  if (existing) await gh.issues.deleteComment({ ...ref, comment_id: existing });
}

/**
 * A short reason that is safe to show on a public PR. Raw errors can contain
 * URLs, model names, or provider messages; those stay in the server log.
 */
export function describeFailure(err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof ModelUnavailableError) return describeModelError(err.detail);
  if (status === 401 || status === 403) return "GitHub refused access. Check the App's permissions on this repository.";
  if (/\b(402|credits?)\b/i.test(message)) return "the model provider account is out of credits.";
  if (/\b429\b|rate.?limit/i.test(message)) return "the model provider is rate limiting. It will work on a later push.";
  if (/timeout|timed out|abort/i.test(message)) return "the review took too long and was stopped.";
  return "an internal error occurred.";
}
