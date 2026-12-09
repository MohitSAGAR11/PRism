import type OpenAI from "openai";
import type { GitHubAppApi } from "../github/app-auth.js";
import { clearFailure, describeFailure, reportFailure } from "../github/failure.js";
import type { RunOptions, RunResult } from "../review/run.js";
import { teamRulesForReview } from "../conventions/team-rules.js";
import type { ConventionStore } from "../conventions/types.js";
import { boundFetch } from "../util/abort.js";
import type { WebhookTask } from "./webhook.js";

export type ReviewTask = Extract<WebhookTask, { kind: "review" }>;

export interface ReviewJobDeps {
  github: GitHubAppApi;
  store: ConventionStore;
  /** OpenRouter client bound to the job's signal. */
  createModelClient: (signal: AbortSignal) => OpenAI;
  /** `run` from review/run.ts; injected so tests can fake the whole pipeline. */
  runReview: (opts: RunOptions) => Promise<RunResult>;
  openRouterKey: string;
  model: string;
  verifyModel: string;
  maxTeamRules: number;
  /** Hard stop for one review. */
  timeoutMs: number;
  log: (entry: Record<string, unknown>) => void;
}

/**
 * One webhook review, end to end:
 *   installation token -> team rules from the DB -> the existing two-pass
 *   pipeline with posting on -> clear any old failure comment.
 * On failure (not supersession) it posts/updates the failure comment and rethrows.
 */
export async function reviewPullRequest(deps: ReviewJobDeps, task: ReviewTask, queueSignal: AbortSignal): Promise<void> {
  const [owner = "", repo = ""] = task.repository.split("/");
  const ref = { owner, repo };
  const signal = AbortSignal.any([queueSignal, AbortSignal.timeout(deps.timeoutMs)]);
  const started = Date.now();
  const gh = await deps.github.installationClient(task.installationId, { fetch: boundFetch(signal) });

  try {
    const teamRules = await teamRulesForReview(deps.store, task.installationId, task.repository, deps.maxTeamRules);
    const result = await deps.runReview({
      gh,
      client: deps.createModelClient(signal),
      openRouterKey: deps.openRouterKey,
      ref,
      pull: task.pull,
      // The server pays for the model, so it picks it. Everything else
      // (severity bar, ignored paths, focus) still comes from the repo's
      // .github/ai-review.yml.
      inputs: { model: deps.model, verifyModel: deps.verifyModel, fallbackModels: [] },
      dryRun: false,
      teamRules,
      log: (message) => deps.log({ msg: "review.progress", repo: task.repository, pull: task.pull, detail: message }),
    });
    await clearFailure(gh, ref, task.pull).catch(() => undefined);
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
    await reportFailure(reporter, ref, task.pull, task.headSha, describeFailure(err)).catch((commentErr: unknown) =>
      deps.log({ msg: "review.failure_comment_failed", error: String(commentErr) }),
    );
    throw err;
  }
}
