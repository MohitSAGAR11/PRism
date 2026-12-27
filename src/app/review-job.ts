import type OpenAI from "openai";
import type { AccountService } from "../account/service.js";
import type { GitHubAppApi } from "../github/app-auth.js";
import type { GitHubClient, RepoRef } from "../github/client.js";
import { isReviewed } from "../github/comments.js";
import { clearFailure, describeFailure, putStatusComment, reportFailure, setupBody } from "../github/failure.js";
import type { ModelProvider } from "../llm/provider.js";
import type { RunOptions, RunResult } from "../review/run.js";
import { teamRulesForReview } from "../conventions/team-rules.js";
import type { ConventionStore } from "../conventions/types.js";
import type { SlidingWindowLimiter } from "../server/limits.js";
import { boundFetch } from "../util/abort.js";
import type { WebhookTask } from "./webhook.js";

export type ReviewTask = Extract<WebhookTask, { kind: "review" }>;

export interface ReviewJobDeps {
  github: GitHubAppApi;
  store: ConventionStore;
  /** Whose key and models to use: the installation's own. */
  accounts: Pick<AccountService, "models">;
  /** Reviews per installation per day. */
  dailyLimit: SlidingWindowLimiter;
  /** Tells the App's own summary comment from a look-alike. */
  appId: number;
  /** For the setup link when an installation has no key. */
  publicUrl?: string;
  /** Client bound to the job's signal. */
  createModelClient: (provider: ModelProvider, signal: AbortSignal) => OpenAI;
  /** `run` from review/run.ts; injected so tests can fake the whole pipeline. */
  runReview: (opts: RunOptions) => Promise<RunResult>;
  maxTeamRules: number;
  /** Hard stop for one review. */
  timeoutMs: number;
  log: (entry: Record<string, unknown>) => void;
}

/**
 * A webhook can arrive hours late (see redelivery.ts), so what it describes may
 * be over: the pull request closed, or a later push already reviewed.
 */
async function reasonToSkip(gh: GitHubClient, ref: RepoRef, task: ReviewTask, appId: number): Promise<string | null> {
  const { data } = await gh.pulls.get({ ...ref, pull_number: task.pull });
  if (data.state !== "open") return "closed";
  if (!task.again && (await isReviewed(gh, ref, task.pull, data.head.sha, appId))) return "already reviewed";
  return null;
}

/**
 * One webhook review, end to end:
 *   installation token -> the installation's key and models -> team rules from
 *   the DB -> the two-pass pipeline with posting on -> clear any old failure comment.
 * Without a key it posts a setup link instead, and calls no model.
 * On failure (not supersession) it posts/updates the failure comment and rethrows.
 */
export async function reviewPullRequest(deps: ReviewJobDeps, task: ReviewTask, queueSignal: AbortSignal): Promise<void> {
  const [owner = "", repo = ""] = task.repository.split("/");
  const ref = { owner, repo };
  const signal = AbortSignal.any([queueSignal, AbortSignal.timeout(deps.timeoutMs)]);
  const started = Date.now();
  const gh = await deps.github.installationClient(task.installationId, { fetch: boundFetch(signal) });
  const status = { gh, ref, pull: task.pull, appId: deps.appId };

  try {
    const skip = await reasonToSkip(gh, ref, task, deps.appId);
    if (skip) {
      deps.log({ msg: "review.skipped", repo: task.repository, pull: task.pull, reason: skip });
      return;
    }
    const account = await deps.accounts.models(task.installationId);
    if (!account) {
      await putStatusComment(status, setupBody(task.installationId, deps.publicUrl));
      deps.log({ msg: "review.needs_setup", repo: task.repository, pull: task.pull });
      return;
    }
    if (!deps.dailyLimit.take(String(task.installationId)).ok) {
      const reason = `this account reached its limit of ${deps.dailyLimit.limit} reviews in 24 hours.`;
      await reportFailure(status, task.headSha, reason, "A commit pushed after that gets a review.");
      deps.log({ msg: "review.daily_limit", repo: task.repository, pull: task.pull });
      return;
    }

    const teamRules = await teamRulesForReview(deps.store, task.installationId, task.repository, deps.maxTeamRules);
    const result = await deps.runReview({
      gh,
      client: deps.createModelClient(account.provider, signal),
      provider: account.provider,
      ref,
      pull: task.pull,
      // The models chosen with the key win over the repo's file. Everything
      // else (severity bar, ignored paths, focus) comes from
      // .github/ai-review.yml on the base branch.
      // Each pass falls back to the other model when its own is overloaded.
      inputs: {
        model: account.model,
        verifyModel: account.verifyModel,
        fallbackModels: [account.model, account.verifyModel],
      },
      configFromBase: true,
      dryRun: false,
      appId: deps.appId,
      ...(task.again ? { full: true } : {}),
      teamRules,
      log: (message) => deps.log({ msg: "review.progress", repo: task.repository, pull: task.pull, detail: message }),
    });
    await clearFailure(status).catch(() => undefined);
    deps.log({
      msg: "review.posted",
      repo: task.repository,
      pull: task.pull,
      ms: Date.now() - started,
      inline: result.split.inline.length,
      summaryOnly: result.split.summaryOnly.length,
      cost: result.usage.cost,
    });
  } catch (err) {
    if (queueSignal.aborted) {
      // A newer push replaced this review. Not a failure; say nothing on the PR.
      deps.log({ msg: "review.superseded", repo: task.repository, pull: task.pull });
      return;
    }
    // The failure comment needs a client that is not already aborted by the timeout.
    const reporter = await deps.github.installationClient(task.installationId);
    await reportFailure({ ...status, gh: reporter }, task.headSha, describeFailure(err)).catch((commentErr: unknown) =>
      deps.log({ msg: "review.failure_comment_failed", error: String(commentErr) }),
    );
    throw err;
  }
}
