import type OpenAI from "openai";
import type { GitHubClient, RepoRef } from "../github/client.js";
import { completeStructured } from "../llm/complete.js";
import { ModelUnavailableError } from "../llm/errors.js";
import type { ModelProvider } from "../llm/provider.js";
import type { LockManager } from "../db/locks.js";
import { buildLearnSystemPrompt, buildLearnUserPrompt, LearnedRulesSchema, MAX_LEARNED_RULES } from "./learn-prompt.js";
import { buildSamples, listRecentMerged, pullNumbers } from "./samples.js";
import type { ConventionStore, LearnedState, RuleInput, TeamRule } from "./types.js";

/**
 * Learning conventions for one scope: fetch recent merged PRs, ask the model
 * for rules, store them. Everything around that one call exists to stop it
 * running when it would be wasted:
 *
 *   staleness    learned recently enough? skip.
 *   backoff      failed recently? wait before retrying.
 *   unchanged    same merged PRs as last time? keep the rules, skip the model.
 *   in-flight    the same scope already learning in this process? share that run.
 *   lock         another instance learning it? skip.
 */

/** After a failed or empty run, wait at least this long before retrying a scope. */
export const RETRY_BACKOFF_MS = 60 * 60 * 1000;
/** Longer than a normal run (≈11 GitHub calls + one model call with retries). */
export const LEARNING_LOCK_TTL_MS = 10 * 60 * 1000;

export type LearnOutcome =
  | { status: "learned"; rules: TeamRule[] }
  | { status: "unchanged"; rules: TeamRule[] }
  | { status: "skipped"; reason: string };

/** The model answered, but with nothing to save. Its message is safe to show. */
export class NoRulesError extends Error {
  override readonly name = "NoRulesError";
}

export interface LearnTarget {
  scope: string;
  ref: RepoRef;
  /** Client that can read the repository (installation token, or public reader). */
  gh: GitHubClient;
  /** The model call, billed to whoever this target belongs to. */
  extractRules: ExtractRules;
}

/** Injected so tests do not need a model. */
export type ExtractRules = (repository: string, samples: string[]) => Promise<RuleInput[]>;

export interface LearnerDeps {
  store: ConventionStore;
  locks: LockManager;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
}

/** Why a scope should not be learned now, or null if it should. Pure, for testing. */
export function skipReason(state: LearnedState, maxAgeMs: number, now: number): string | null {
  if (state.learnedAt && now - state.learnedAt.getTime() < maxAgeMs) {
    return `learned ${Math.round((now - state.learnedAt.getTime()) / 60_000)} min ago`;
  }
  const backoff = Math.min(maxAgeMs, RETRY_BACKOFF_MS);
  if (state.attemptedAt && now - state.attemptedAt.getTime() < backoff) {
    // Only reached when the last attempt did not end in a successful save.
    return `last attempt ${Math.round((now - state.attemptedAt.getTime()) / 60_000)} min ago`;
  }
  return null;
}

export class ConventionLearner {
  private readonly inFlight = new Map<string, Promise<LearnOutcome>>();
  private readonly now: () => number;
  private readonly log: (entry: Record<string, unknown>) => void;

  constructor(private readonly deps: LearnerDeps) {
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => {});
  }

  /** Learn unless the scope is fresh. What webhooks and the schedule call. */
  learnIfStale(target: LearnTarget, maxAgeMs: number): Promise<LearnOutcome> {
    const running = this.inFlight.get(target.scope);
    if (running) return running;

    const run = this.lockedRun(target, maxAgeMs).finally(() => this.inFlight.delete(target.scope));
    this.inFlight.set(target.scope, run);
    return run;
  }

  /** Learn now, ignoring staleness and the "unchanged" shortcut. What the CLI calls. */
  async learnNow(target: LearnTarget): Promise<LearnOutcome> {
    await this.deps.store.markAttempt(target.scope);
    return this.learn(target, null);
  }

  private async lockedRun(target: LearnTarget, maxAgeMs: number): Promise<LearnOutcome> {
    const release = await this.deps.locks.acquire(`learning:${target.scope}`, LEARNING_LOCK_TTL_MS);
    if (!release) return { status: "skipped", reason: "another instance is learning it" };
    try {
      // Read state *after* taking the lock, so a run another instance just
      // finished is seen and not repeated.
      const state = await this.deps.store.getLearned(target.scope);
      const reason = skipReason(state, maxAgeMs, this.now());
      if (reason) return { status: "skipped", reason };
      await this.deps.store.markAttempt(target.scope);
      return await this.learn(target, state);
    } finally {
      await release().catch((err: unknown) =>
        this.log({ msg: "learn.unlock_failed", scope: target.scope, error: String(err) }),
      );
    }
  }

  private async learn(target: LearnTarget, previous: LearnedState | null): Promise<LearnOutcome> {
    const repository = `${target.ref.owner}/${target.ref.repo}`;
    const merged = await listRecentMerged(target.gh, target.ref);
    if (merged.length === 0) {
      return { status: "skipped", reason: `${repository} has no merged pull requests to learn from yet` };
    }

    const sampled = pullNumbers(merged);
    if (previous && previous.rules.length > 0 && previous.sampledPulls.join(",") === sampled.join(",")) {
      await this.deps.store.markUnchanged(target.scope);
      return { status: "unchanged", rules: previous.rules };
    }

    const samples = await buildSamples(target.gh, target.ref, merged);
    const found = await target.extractRules(repository, samples).catch((err: unknown) => {
      throw new ModelUnavailableError(err instanceof Error ? err.message : String(err));
    });
    const rules = found.slice(0, MAX_LEARNED_RULES);
    if (rules.length === 0) {
      // Keep whatever was learned before: an empty answer is a bad run, not "no conventions".
      throw new NoRulesError(`the model returned no rules for ${repository}; existing rules were kept.`);
    }

    const saved = await this.deps.store.saveLearned(target.scope, rules, sampled);
    this.log({ msg: "learn.saved", scope: target.scope, rules: saved.length, pulls: sampled.length });
    return { status: "learned", rules: saved };
  }
}

/** The real `ExtractRules`: one structured call through the existing model path. */
export function modelRuleExtractor(opts: {
  client: OpenAI;
  provider: ModelProvider;
  model: string;
  fallbackModels?: string[];
}): ExtractRules {
  return async (repository, samples) => {
    const res = await completeStructured({
      client: opts.client,
      provider: opts.provider,
      model: opts.model,
      fallbackModels: opts.fallbackModels ?? [],
      system: buildLearnSystemPrompt(),
      user: buildLearnUserPrompt(repository, samples),
      schema: LearnedRulesSchema,
      schemaName: "learned_rules",
      effort: "medium",
      maxTokens: 6_000,
    });
    return res.value.rules;
  };
}
