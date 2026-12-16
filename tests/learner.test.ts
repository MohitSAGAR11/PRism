import { describe, expect, it, vi } from "vitest";
import { ConventionLearner, RETRY_BACKOFF_MS, skipReason, type ExtractRules } from "../src/conventions/learner.js";
import { buildLearnUserPrompt } from "../src/conventions/learn-prompt.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import { formatSample } from "../src/conventions/samples.js";
import type { LearnedState } from "../src/conventions/types.js";
import { MemoryLocks } from "../src/db/locks.js";
import { fakeGitHub, fakeState } from "./helpers/fake-github.js";

const MIN = 60_000;
const state = (over: Partial<LearnedState> = {}): LearnedState => ({
  rules: [],
  learnedAt: null,
  attemptedAt: null,
  sampledPulls: [],
  ...over,
});

describe("skipReason", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms);

  it("learns a scope that was never learned", () => {
    expect(skipReason(state(), 10 * MIN, now)).toBeNull();
  });

  it("skips a scope learned inside the window", () => {
    expect(skipReason(state({ learnedAt: ago(3 * MIN), attemptedAt: ago(3 * MIN) }), 10 * MIN, now)).toMatch(/learned 3 min ago/);
  });

  it("backs off after a failed attempt, capped by the window", () => {
    const failed = state({ learnedAt: ago(48 * 60 * MIN), attemptedAt: ago(20 * MIN) });
    expect(skipReason(failed, 24 * 60 * MIN, now)).toMatch(/last attempt/);
    // A 10-minute window cannot impose a 60-minute backoff.
    expect(skipReason(failed, 10 * MIN, now)).toBeNull();
    expect(skipReason(state({ attemptedAt: ago(RETRY_BACKOFF_MS + MIN) }), 24 * 60 * MIN, now)).toBeNull();
  });

  it("never skips with a zero window (manual relearn)", () => {
    expect(skipReason(state({ learnedAt: new Date(now), attemptedAt: new Date(now) }), 0, now)).toBeNull();
  });
});

describe("formatSample", () => {
  it("drops lockfiles and truncates on a line boundary", () => {
    const text = formatSample(
      { number: 4, title: "Add retries" },
      [
        { filename: "package-lock.json", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" },
        { filename: "src/a.ts", status: "modified", patch: "@@ -1,1 +1,2 @@\n a\n+" + "x".repeat(300) },
      ],
      120,
    );
    expect(text).not.toContain("package-lock");
    expect(text).toContain("PR #4: Add retries");
    expect(text.endsWith("[truncated]")).toBe(true);
  });
});

describe("buildLearnUserPrompt", () => {
  it("wraps samples as untrusted data", () => {
    const prompt = buildLearnUserPrompt("o/r", ["PR #1: x"]);
    expect(prompt).toContain('<merged_pull_requests repository="o/r">');
    expect(prompt).toContain('<sample index="1">');
  });
});

function setup(extract: ExtractRules = async () => [
  { rule: "Use early returns", rationale: "#1 #2", category: "style", severity: "low" },
]) {
  const gh = fakeState({
    pulls: [
      { number: 2, title: "Second", merged_at: "2026-01-02" },
      { number: 1, title: "First", merged_at: "2026-01-01" },
      { number: 3, title: "Closed unmerged", merged_at: null },
    ],
    files: {
      1: [{ filename: "src/a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" }],
      2: [{ filename: "src/b.ts", status: "added", patch: "@@ -0,0 +1 @@\n+c" }],
    },
  });
  const store = new MemoryConventionStore();
  const extractRules = vi.fn(extract);
  const learner = new ConventionLearner({ store, locks: new MemoryLocks() });
  const target = { scope: "installation:1:o/r", ref: { owner: "o", repo: "r" }, gh: fakeGitHub(gh), extractRules };
  return { gh, store, extractRules, learner, target };
}

describe("ConventionLearner", () => {
  it("learns from merged PRs only and stores the rules", async () => {
    const { learner, target, store, extractRules } = setup();
    const outcome = await learner.learnIfStale(target, 10 * MIN);
    expect(outcome.status).toBe("learned");
    expect(extractRules).toHaveBeenCalledTimes(1);
    const samples = extractRules.mock.calls[0]![1];
    expect(samples).toHaveLength(2);
    expect((await store.getLearned(target.scope)).sampledPulls).toEqual([1, 2]);
  });

  it("skips while fresh", async () => {
    const { learner, target, extractRules } = setup();
    await learner.learnIfStale(target, 10 * MIN);
    const second = await learner.learnIfStale(target, 10 * MIN);
    expect(second.status).toBe("skipped");
    expect(extractRules).toHaveBeenCalledTimes(1);
  });

  it("skips the model when no new PR merged", async () => {
    const { learner, target, extractRules, gh } = setup();
    await learner.learnIfStale(target, 10 * MIN);
    gh.calls.length = 0;
    const outcome = await learner.learnIfStale(target, 0);
    expect(outcome.status).toBe("unchanged");
    expect(extractRules).toHaveBeenCalledTimes(1);
    expect(gh.calls).toEqual(["pulls.list"]); // one request, no file fetches
  });

  it("shares one run between concurrent callers", async () => {
    const { learner, target, extractRules } = setup();
    const [a, b] = await Promise.all([learner.learnIfStale(target, 0), learner.learnIfStale(target, 0)]);
    expect(a).toBe(b);
    expect(extractRules).toHaveBeenCalledTimes(1);
  });

  it("keeps previous rules when the model returns nothing", async () => {
    const { learner, target, store, gh } = setup();
    await learner.learnNow(target);
    const empty = setup(async () => []);
    const learner2 = new ConventionLearner({ store, locks: new MemoryLocks() });
    gh.pulls.unshift({ number: 9, title: "New", merged_at: "2026-02-01" });
    await expect(learner2.learnNow({ ...target, extractRules: empty.extractRules })).rejects.toThrow(/no rules/);
    expect((await store.getLearned(target.scope)).rules).toHaveLength(1);
  });

  it("skips a repository with no merged PRs, without calling the model", async () => {
    const { learner, target, gh, extractRules } = setup();
    gh.pulls = [];
    expect(await learner.learnNow(target)).toMatchObject({ status: "skipped", reason: expect.stringMatching(/no merged pull requests/) });
    expect(extractRules).not.toHaveBeenCalled();
  });

  it("does not learn when another instance holds the lock", async () => {
    const { store, target } = setup();
    const locks = new MemoryLocks();
    await locks.acquire(`learning:${target.scope}`, 60_000);
    const learner = new ConventionLearner({ store, locks });
    expect(await learner.learnIfStale(target, 0)).toEqual({ status: "skipped", reason: "another instance is learning it" });
  });

});
