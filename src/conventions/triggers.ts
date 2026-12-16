import type { GitHubAppApi } from "../github/app-auth.js";
import type { GitHubClient } from "../github/client.js";
import { describeFailure } from "../github/failure.js";
import { NoRulesError, type ConventionLearner, type ExtractRules, type LearnOutcome } from "./learner.js";
import { installationScope } from "./scopes.js";
import type { ConventionSource, ConventionStore } from "./types.js";

/**
 * When learning happens. Reviews never learn; they only read saved rules.
 * Learning is triggered by events that can change a repository's conventions:
 *
 * | Trigger                    | Target repository       | Each source        |
 * |----------------------------|-------------------------|--------------------|
 * | PR merged in the target    | if older than 10 min    | if older than 24 h |
 * | Settings saved             | if older than 24 h      | if older than 24 h |
 * | App installed / repo added | if older than 24 h      | -                  |
 * | Hourly schedule            | -                       | public, if > 24 h  |
 * | Manual "learn now" (API)   | always (*)              | -                  |
 *
 * (*) Still skips the model call when no new PR merged since the last run.
 *
 * The 10-minute window treats a burst of merges as one run; merges skipped by
 * it are still among the last 10 merged PRs next time, so nothing is lost.
 *
 * Every run is billed to the installation it is for. One without an API key
 * learns nothing until a key is added.
 */

export const TARGET_COOLDOWN_MS = 10 * 60 * 1000;
export const SOURCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Each install-time run is a model call; the rest learn on first merge or setup. */
export const MAX_REPOS_LEARNED_ON_INSTALL = 10;
/** Full runs per scheduled check: about 11 requests each on the shared GitHub token. */
export const MAX_SCHEDULED_RUNS = 20;

export interface TriggerDeps {
  learner: ConventionLearner;
  github: GitHubAppApi;
  store: ConventionStore;
  /** Read-only client for public sources: GITHUB_TOKEN, or anonymous. */
  publicReader: GitHubClient;
  /** The installation's own model, or null when it has no API key. */
  extractorFor: (installationId: number) => Promise<ExtractRules | null>;
  log: (entry: Record<string, unknown>) => void;
}

function splitName(fullName: string): { owner: string; repo: string } {
  const [owner = "", repo = ""] = fullName.split("/");
  return { owner, repo };
}

export class LearningTriggers {
  constructor(private readonly deps: TriggerDeps) {}

  async onMerged(installationId: number, repository: string): Promise<void> {
    await this.learnTarget(installationId, repository, TARGET_COOLDOWN_MS);
    const settings = await this.deps.store.getSettings(installationId, repository);
    for (const source of settings?.sources ?? []) {
      await this.learnSource(installationId, source, SOURCE_MAX_AGE_MS);
    }
  }

  async onInstalled(installationId: number, repositories: string[]): Promise<void> {
    const now = repositories.slice(0, MAX_REPOS_LEARNED_ON_INSTALL);
    if (repositories.length > now.length) {
      this.deps.log({ msg: "learn.install_capped", installationId, total: repositories.length, now: now.length });
    }
    // One at a time: each run is a model call.
    for (const repository of now) {
      await this.learnTarget(installationId, repository, SOURCE_MAX_AGE_MS);
    }
  }

  async onSettingsSaved(installationId: number, repository: string, sources: ConventionSource[]): Promise<void> {
    await this.learnTarget(installationId, repository, SOURCE_MAX_AGE_MS);
    for (const source of sources) await this.learnSource(installationId, source, SOURCE_MAX_AGE_MS);
  }

  /** Manual relearn from the settings page. maxAge 0 = never "fresh"; the lock still applies. */
  async learnNow(installationId: number, repository: string): Promise<LearnOutcome> {
    return this.learnTargetOutcome(installationId, repository, 0);
  }

  /**
   * Public sources get no webhooks (the App is not installed there), so they
   * are refreshed on a schedule. Up to MAX_SCHEDULED_RUNS full runs per check;
   * "unchanged" runs cost one request and do not count.
   */
  async refreshPublicSources(): Promise<void> {
    let fullRuns = 0;
    for (const { installationId, repository } of await this.deps.store.listPublicSources()) {
      if (fullRuns >= MAX_SCHEDULED_RUNS) break;
      const outcome = await this.safely(repository, () =>
        this.learn(installationId, repository, this.deps.publicReader, SOURCE_MAX_AGE_MS),
      );
      if (outcome === null || outcome.status === "learned") fullRuns += 1;
    }
  }

  private async learnTarget(installationId: number, repository: string, maxAgeMs: number): Promise<void> {
    await this.learnTargetOutcome(installationId, repository, maxAgeMs).catch(() => undefined);
  }

  private async learnTargetOutcome(installationId: number, repository: string, maxAgeMs: number): Promise<LearnOutcome> {
    try {
      const gh = await this.deps.github.installationClient(installationId);
      const outcome = await this.learn(installationId, repository, gh, maxAgeMs);
      this.logOutcome(repository, outcome);
      return outcome;
    } catch (err) {
      this.logFailure(repository, err);
      // Whoever pressed "Learn now" cannot read the server log, so say why here.
      const reason = err instanceof NoRulesError ? err.message : describeFailure(err);
      throw new Error(`Learning failed for ${repository}: ${reason}`);
    }
  }

  private async learnSource(installationId: number, source: ConventionSource, maxAgeMs: number): Promise<void> {
    await this.safely(source.repository, async () => {
      const gh =
        source.visibility === "public"
          ? this.deps.publicReader
          : await this.deps.github.installationClient(installationId);
      return this.learn(installationId, source.repository, gh, maxAgeMs);
    });
  }

  private async learn(
    installationId: number,
    repository: string,
    gh: GitHubClient,
    maxAgeMs: number,
  ): Promise<LearnOutcome> {
    const extractRules = await this.deps.extractorFor(installationId);
    if (!extractRules) return { status: "skipped", reason: "no API key has been added yet" };
    return this.deps.learner.learnIfStale(
      { scope: installationScope(installationId, repository), ref: splitName(repository), gh, extractRules },
      maxAgeMs,
    );
  }

  /** One repository failing must not stop the others; log and return null. */
  private async safely(repository: string, fn: () => Promise<LearnOutcome>): Promise<LearnOutcome | null> {
    try {
      const outcome = await fn();
      this.logOutcome(repository, outcome);
      return outcome;
    } catch (err) {
      this.logFailure(repository, err);
      return null;
    }
  }

  private logOutcome(repository: string, outcome: LearnOutcome): void {
    this.deps.log({
      msg: "learn.outcome",
      repository,
      status: outcome.status,
      ...(outcome.status === "skipped" ? { reason: outcome.reason } : { rules: outcome.rules.length }),
    });
  }

  private logFailure(repository: string, err: unknown): void {
    this.deps.log({ msg: "learn.failed", repository, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Run `refreshPublicSources` every hour, starting a minute after boot. Every
 * instance runs this; the learning lock and staleness check keep each source
 * to one run per window across all of them. Returns a stop function.
 */
export function startPublicSourceRefresh(
  triggers: LearningTriggers,
  log: (entry: Record<string, unknown>) => void,
  intervalMs = 60 * 60 * 1000,
  firstDelayMs = 60 * 1000,
): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await triggers.refreshPublicSources();
    } catch (err) {
      log({ msg: "learn.schedule_failed", error: err instanceof Error ? err.message : String(err) });
    } finally {
      running = false;
    }
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    void tick();
    interval = setInterval(() => void tick(), intervalMs);
    interval.unref();
  }, firstDelayMs);
  first.unref();
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}
