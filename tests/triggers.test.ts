import { describe, expect, it, vi } from "vitest";
import type { ConventionLearner, LearnTarget } from "../src/conventions/learner.js";
import { ModelUnavailableError } from "../src/llm/errors.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import {
  LearningTriggers,
  MAX_REPOS_LEARNED_ON_INSTALL,
  MAX_SCHEDULED_RUNS,
  SOURCE_MAX_AGE_MS,
  startPublicSourceRefresh,
  TARGET_COOLDOWN_MS,
} from "../src/conventions/triggers.js";
import { FakeGitHubApp, fakeGitHub, fakeState } from "./helpers/fake-github.js";

function setup(outcome: "learned" | "unchanged" | "fail" = "learned", hasKey = true) {
  const calls: Array<{ scope: string; maxAge: number }> = [];
  const learner = {
    learnIfStale: vi.fn(async (target: LearnTarget, maxAge: number) => {
      calls.push({ scope: target.scope, maxAge });
      if (outcome === "fail") throw new ModelUnavailableError("429 secret-account over quota");
      return { status: outcome, rules: [] };
    }),
  };
  const store = new MemoryConventionStore();
  const github = new FakeGitHubApp({ 1: [{ id: 7, fullName: "o/app", private: true }] });
  const triggers = new LearningTriggers({
    learner: learner as unknown as ConventionLearner,
    github,
    store,
    publicReader: fakeGitHub(fakeState()),
    extractorFor: async () => (hasKey ? async () => [] : null),
    log: () => {},
  });
  return { triggers, store, calls, github };
}

describe("LearningTriggers", () => {
  it("on merge: target with the short cooldown, sources with the daily window", async () => {
    const { triggers, store, calls } = setup();
    await store.saveSources(1, "o/app", [
      { repository: "redis/redis", visibility: "public" },
      { repository: "o/standards", visibility: "installation" },
    ]);
    await triggers.onMerged(1, "o/app");
    expect(calls).toEqual([
      { scope: "installation:1:o/app", maxAge: TARGET_COOLDOWN_MS },
      { scope: "installation:1:redis/redis", maxAge: SOURCE_MAX_AGE_MS },
      { scope: "installation:1:o/standards", maxAge: SOURCE_MAX_AGE_MS },
    ]);
  });

  it("learns nothing for an installation without an API key", async () => {
    const { triggers, store, calls } = setup("learned", false);
    await store.saveSources(1, "o/app", [{ repository: "redis/redis", visibility: "public" }]);
    await triggers.onMerged(1, "o/app");
    await triggers.refreshPublicSources();
    expect(await triggers.learnNow(1, "o/app")).toEqual({ status: "skipped", reason: "no API key has been added yet" });
    expect(calls).toEqual([]);
  });

  it("on install: learns at most the first N repositories", async () => {
    const { triggers, calls } = setup();
    const repos = Array.from({ length: MAX_REPOS_LEARNED_ON_INSTALL + 5 }, (_, i) => `o/r${i}`);
    await triggers.onInstalled(1, repos);
    expect(calls).toHaveLength(MAX_REPOS_LEARNED_ON_INSTALL);
  });

  it("one failing repository does not stop the others", async () => {
    const { triggers, calls } = setup("fail");
    await expect(triggers.onInstalled(1, ["o/a", "o/b"])).resolves.toBeUndefined();
    expect(calls).toHaveLength(2);
    await expect(triggers.learnNow(1, "o/a")).rejects.toThrow("Learning failed for o/a: the model provider is rate limiting this key.");
  });

  it("scheduled refresh stops after the run budget; unchanged runs are free", async () => {
    const learned = setup("learned");
    for (let i = 0; i < MAX_SCHEDULED_RUNS + 2; i += 1) {
      await learned.store.saveSources(1, `o/t${i}`, [{ repository: `pub/s${i}`, visibility: "public" }]);
    }
    await learned.triggers.refreshPublicSources();
    expect(learned.calls).toHaveLength(MAX_SCHEDULED_RUNS);

    const quiet = setup("unchanged");
    for (let i = 0; i < MAX_SCHEDULED_RUNS + 2; i += 1) {
      await quiet.store.saveSources(1, `o/t${i}`, [{ repository: `pub/s${i}`, visibility: "public" }]);
    }
    await quiet.triggers.refreshPublicSources();
    expect(quiet.calls).toHaveLength(MAX_SCHEDULED_RUNS + 2);
  });
});

describe("startPublicSourceRefresh", () => {
  it("first runs after the start delay, then on every interval, until stopped", async () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn(async () => {});
      const stop = startPublicSourceRefresh({ refreshPublicSources: refresh } as unknown as LearningTriggers, () => {}, 1_000, 100);
      await vi.advanceTimersByTimeAsync(99);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(3);
      stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
