import type { GitHubClient, RepoRef } from "./client.js";
import type { CommentAuthor, Owns } from "./identity.js";
import { isTrustedAuthor } from "./trust.js";
import { parseState, type ReviewState, type Seal } from "../review/incremental.js";
import { extractFingerprints } from "../review/schema.js";
import { SHA_PREFIX, SUMMARY_MARKER, type InlineComment } from "../review/render.js";

export interface PostOptions {
  gh: GitHubClient;
  ref: RepoRef;
  pull: number;
  headSha: string;
  inline: InlineComment[];
  summary: string;
  /** Hidden marker for the next run. It has to end the comment to be read. */
  state?: string;
  /** Tells the running identity's comments apart, so its own summary is the one updated. */
  owns?: Owns | null;
  /** Never update a summary the identity does not own. */
  createIfNotOwned?: boolean;
}

/** GitHub refuses a longer comment. */
const MAX_COMMENT_CHARS = 65_536;

/**
 * Whether a marker in this comment may be acted on: ours, a bot's or a
 * maintainer's. Anyone else can paste one.
 */
function believable(
  comment: CommentAuthor & { author_association?: string; user?: { type?: string } | null },
  owns?: Owns | null,
): boolean {
  return Boolean(owns?.(comment)) || comment.user?.type === "Bot" || isTrustedAuthor(comment.author_association);
}

/**
 * Fingerprints of findings this bot has already posted, across every push.
 *
 * Read from both the inline review comments and the summary body, because a
 * finding demoted to the summary on one push should not reappear inline on the
 * next just because it moved between the two places.
 */
export async function collectPostedFingerprints(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  owns?: Owns | null,
): Promise<Set<string>> {
  const fingerprints = new Set<string>();

  const reviewComments = await gh.paginate(gh.pulls.listReviewComments, {
    ...ref,
    pull_number: pull,
    per_page: 100,
  });
  for (const c of reviewComments.filter((c) => believable(c, owns))) {
    for (const fp of extractFingerprints(c.body ?? "")) fingerprints.add(fp);
  }

  const issueComments = await gh.paginate(gh.issues.listComments, {
    ...ref,
    issue_number: pull,
    per_page: 100,
  });
  for (const c of issueComments.filter((c) => believable(c, owns))) {
    for (const fp of extractFingerprints(c.body ?? "")) fingerprints.add(fp);
  }

  return fingerprints;
}

/** Summary comments on a pull request, newest first. Anyone can paste the marker. */
async function summaryComments(gh: GitHubClient, ref: RepoRef, pull: number) {
  const comments = await gh.paginate(gh.issues.listComments, {
    ...ref,
    issue_number: pull,
    per_page: 100,
  });
  return comments.filter((c) => (c.body ?? "").includes(SUMMARY_MARKER)).reverse();
}

/** The bot's own summary comment, if it has posted one before. */
export async function findSummaryComment(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  owns?: Owns | null,
  createIfNotOwned = false,
): Promise<{ id: number; body: string } | null> {
  const comments = await summaryComments(gh, ref, pull);
  const own = owns ? comments.find(owns) : undefined;
  // A maintainer's CLI run may update the Action's. The App only ever reads its
  // own back, so it must not write into anyone else's.
  const found = own ?? (createIfNotOwned ? undefined : comments.find((c) => believable(c)));
  return found ? { id: found.id, body: found.body ?? "" } : null;
}

/** What the last review by this identity left behind. Nobody else's word is taken. */
export async function loadReviewState(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  owns: Owns,
  seal: Seal,
): Promise<ReviewState | null> {
  const own = (await summaryComments(gh, ref, pull)).find(owns);
  return own ? parseState(own.body ?? "", seal) : null;
}

export function lastReviewedSha(summaryBody: string): string | null {
  const m = new RegExp(SHA_PREFIX + "([0-9a-f]{7,40})").exec(summaryBody);
  return m ? m[1]! : null;
}

/** Whether this App's own summary already covers a commit. Anyone can paste the marker; only the App can sign it. */
export async function isReviewed(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  headSha: string,
  appId: number,
): Promise<boolean> {
  const comments = await gh.paginate(gh.issues.listComments, { ...ref, issue_number: pull, per_page: 100 });
  return comments.some(
    (c) =>
      c.performed_via_github_app?.id === appId &&
      (c.body ?? "").includes(SUMMARY_MARKER) &&
      lastReviewedSha(c.body ?? "") === headSha,
  );
}

export interface PostResult {
  inlinePosted: number;
  degraded: boolean;
}

/**
 * Post the review.
 *
 * GitHub rejects the whole review with a 422 if any single comment names a line
 * outside the diff, so a failure here falls back to posting everything as one
 * summary comment. Losing inline placement is much better than losing the
 * review.
 */
export async function postReview(opts: PostOptions): Promise<PostResult> {
  const { gh, ref, pull } = opts;

  if (opts.inline.length > 0) {
    try {
      await gh.pulls.createReview({
        ...ref,
        pull_number: pull,
        commit_id: opts.headSha,
        event: "COMMENT",
        comments: opts.inline.map((c) => ({
          path: c.path,
          line: c.line,
          side: c.side,
          body: c.body,
        })),
      });
      await upsertSummary(opts);
      return { inlinePosted: opts.inline.length, degraded: false };
    } catch {
      const appended =
        opts.summary +
        "\n\n### Inline placement failed\n\n" +
        "GitHub rejected the inline comments, so they are inlined here instead.\n\n" +
        opts.inline
          .map((c) => "#### `" + c.path + ":" + String(c.line) + "`\n\n" + c.body)
          .join("\n\n");
      await upsertSummary({ ...opts, summary: appended });
      return { inlinePosted: 0, degraded: true };
    }
  }

  await upsertSummary(opts);
  return { inlinePosted: 0, degraded: false };
}

async function upsertSummary(opts: PostOptions): Promise<void> {
  const existing = await findSummaryComment(opts.gh, opts.ref, opts.pull, opts.owns, opts.createIfNotOwned);
  const withState = opts.state ? `${opts.summary}\n${opts.state}` : opts.summary;
  const body = withState.length > MAX_COMMENT_CHARS ? opts.summary : withState;
  if (existing) {
    await opts.gh.issues.updateComment({
      ...opts.ref,
      comment_id: existing.id,
      body,
    });
    return;
  }
  await opts.gh.issues.createComment({
    ...opts.ref,
    issue_number: opts.pull,
    body,
  });
}
