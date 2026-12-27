import { describe, expect, it, vi } from "vitest";
import type OpenAI from "openai";
import { reviewPullRequest, type ReviewJobDeps, type ReviewTask } from "../src/app/review-job.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import { installationScope } from "../src/conventions/scopes.js";
import { SlidingWindowLimiter } from "../src/server/limits.js";
import { ModelUnavailableError } from "../src/llm/errors.js";
import { clearFailure, describeFailure, FAILURE_MARKER, failureBody, reportFailure } from "../src/github/failure.js";
import { SHA_PREFIX, SUMMARY_MARKER } from "../src/review/render.js";
import type { RunOptions, RunResult } from "../src/review/run.js";
import { FakeGitHubApp, fakeGitHub, fakeState } from "./helpers/fake-github.js";

const TASK: ReviewTask = { kind: "review", installationId: 1, repository: "o/app", pull: 7, headSha: "abcdef1234" };

const APP_ID = 99;

const RESULT = {
  split: { inline: [], summaryOnly: [], belowBar: [], duplicates: [] },
  usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 },
} as unknown as RunResult;

const ACCOUNT = {
  provider: { baseUrl: "https://models.test/v1", apiKey: "their-key" },
  model: "find/model",
  verifyModel: "verify/model",
};

function deps(over: Partial<ReviewJobDeps> = {}) {
  const gh = fakeState();
  const store = new MemoryConventionStore();
  const runReview = vi.fn(async (_opts: RunOptions) => RESULT);
  const all: ReviewJobDeps = {
    github: new FakeGitHubApp({ 1: [{ id: 7, fullName: "o/app", private: false }] }, fakeGitHub(gh)),
    store,
    accounts: { models: async () => ACCOUNT },
    dailyLimit: new SlidingWindowLimiter(10, 60_000),
    publicUrl: "https://prism.test",
    createModelClient: () => ({}) as OpenAI,
    runReview,
    appId: APP_ID,
    maxTeamRules: 40,
    timeoutMs: 60_000,
    log: () => {},
    ...over,
  };
  return { all, gh, store, runReview };
}

describe("reviewPullRequest", () => {
  it("runs the pipeline with posting on, the installation's key and models, and the repo's team rules", async () => {
    const { all, store, runReview } = deps();
    await store.addCustom(installationScope(1, "o/app"), {
      rule: "Never log tokens",
      rationale: "security",
      category: "security",
      severity: "high",
    });
    await reviewPullRequest(all, TASK, new AbortController().signal);
    const opts = runReview.mock.calls[0]![0];
    expect(opts.dryRun).toBe(false);
    expect(opts.ref).toEqual({ owner: "o", repo: "app" });
    expect(opts.pull).toBe(7);
    expect(opts.inputs).toEqual({ model: "find/model", verifyModel: "verify/model", fallbackModels: ["find/model", "verify/model"] });
    expect(opts.provider).toEqual(ACCOUNT.provider);
    // The pull request's author must not be able to change the review settings.
    expect(opts.configFromBase).toBe(true);
    expect(opts.appId).toBe(APP_ID);
    expect(opts.full).toBeUndefined();
    expect(opts.teamRules).toContain("Never log tokens");
  });

  it("without a key: posts one setup link and calls no model", async () => {
    const { all, gh, runReview } = deps({ accounts: { models: async () => null } });
    await reviewPullRequest(all, TASK, new AbortController().signal);
    await reviewPullRequest(all, TASK, new AbortController().signal);
    expect(runReview).not.toHaveBeenCalled();
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]?.body).toContain("https://prism.test/setup?installation_id=1");
  });

  it("stops at the daily limit and says so", async () => {
    const { all, gh, runReview } = deps({ dailyLimit: new SlidingWindowLimiter(1, 60_000) });
    await reviewPullRequest(all, TASK, new AbortController().signal);
    await reviewPullRequest(all, TASK, new AbortController().signal);
    expect(runReview).toHaveBeenCalledTimes(1);
    expect(gh.comments[0]?.body).toContain("limit of 1 reviews");
    expect(gh.comments[0]?.body).not.toMatch(/API key/);
  });

  it("skips a pull request that was closed before its webhook got through", async () => {
    const { all, gh, runReview } = deps();
    gh.pull = { ...gh.pull, state: "closed" };
    await reviewPullRequest(all, TASK, new AbortController().signal);
    expect(runReview).not.toHaveBeenCalled();
    expect(gh.comments).toEqual([]);
  });

  describe("when the summary already covers the current commit", () => {
    const summary = (appId: number) => ({
      id: 5,
      body: `x\n${SUMMARY_MARKER}\n<!-- ${SHA_PREFIX}${TASK.headSha} -->`,
      performed_via_github_app: { id: appId },
    });

    it("does not review it again, or spend one of the day's reviews", async () => {
      const take = vi.fn(() => ({ ok: true }));
      const { all, gh, runReview } = deps({ dailyLimit: { take, limit: 10 } as unknown as SlidingWindowLimiter });
      gh.comments.push(summary(APP_ID));
      await reviewPullRequest(all, TASK, new AbortController().signal);
      expect(runReview).not.toHaveBeenCalled();
      expect(take).not.toHaveBeenCalled();
    });

    it("reviews it again when the pull request is reopened", async () => {
      const { all, gh, runReview } = deps();
      gh.comments.push(summary(APP_ID));
      await reviewPullRequest(all, { ...TASK, again: true }, new AbortController().signal);
      expect(runReview).toHaveBeenCalledTimes(1);
      expect(runReview.mock.calls[0]![0].full).toBe(true);
    });

    it("ignores a look-alike comment someone else wrote", async () => {
      const { all, gh, runReview } = deps();
      gh.comments.push(summary(APP_ID + 1), { id: 6, body: summary(0).body });
      await reviewPullRequest(all, TASK, new AbortController().signal);
      expect(runReview).toHaveBeenCalledTimes(1);
    });

    it("reviews a newer commit", async () => {
      const { all, gh, runReview } = deps();
      gh.comments.push(summary(APP_ID));
      gh.pull = { state: "open", head: { sha: "fedcba9876" } };
      await reviewPullRequest(all, TASK, new AbortController().signal);
      expect(runReview).toHaveBeenCalledTimes(1);
    });
  });

  it("clears an earlier failure comment after a successful review", async () => {
    const { all, gh } = deps();
    gh.comments.push({ id: 1, body: failureBody("abc", "x"), performed_via_github_app: { id: APP_ID } });
    await reviewPullRequest(all, TASK, new AbortController().signal);
    expect(gh.comments).toEqual([]);
  });

  it("posts one failure comment and rethrows when the review fails", async () => {
    const { all, gh } = deps({ runReview: vi.fn(async () => Promise.reject(new Error("429 rate limited"))) });
    await expect(reviewPullRequest(all, TASK, new AbortController().signal)).rejects.toThrow("429");
    await expect(reviewPullRequest(all, TASK, new AbortController().signal)).rejects.toThrow("429");
    expect(gh.comments).toHaveLength(1); // updated, not duplicated
    expect(gh.comments[0]?.body).toContain(FAILURE_MARKER);
    expect(gh.comments[0]?.body).toContain("rate limiting");
  });

  it("stays silent when a newer push superseded the review", async () => {
    const controller = new AbortController();
    const { all, gh } = deps({
      runReview: vi.fn(async () => {
        controller.abort();
        throw new Error("aborted");
      }),
    });
    await reviewPullRequest(all, TASK, controller.signal);
    expect(gh.comments).toEqual([]);
  });
});

describe("failure comments", () => {
  it("maps errors to reasons that are safe to show publicly", () => {
    expect(describeFailure(Object.assign(new Error("x"), { status: 403 }))).toMatch(/permissions/);
    expect(describeFailure(new ModelUnavailableError("401 key sk-abcdefgh is bad"))).toBe("the model provider rejected the API key.");
    expect(describeFailure(new Error("402 Insufficient credits"))).toMatch(/credits/);
    expect(describeFailure(new Error("The operation was aborted due to timeout"))).toMatch(/too long/);
    expect(describeFailure(new Error("secret internal detail at https://x"))).toBe("an internal error occurred.");
  });

  it("creates the comment once and updates it afterwards", async () => {
    const gh = fakeState();
    const target = { gh: fakeGitHub(gh), ref: { owner: "o", repo: "r" }, pull: 1, appId: APP_ID };
    await reportFailure(target, "aaaaaaa1", "first");
    await reportFailure(target, "bbbbbbb2", "second");
    expect(gh.calls).toEqual(["issues.createComment", "issues.updateComment"]);
    expect(gh.comments[0]?.body).toContain("`bbbbbbb`");
  });

  it("never edits or deletes a comment that a person or another bot pasted the marker into", async () => {
    const gh = fakeState();
    const body = `Why?\n${failureBody("abc", "x")}`;
    const pasted = [{ id: 1, body }, { id: 2, body, performed_via_github_app: { id: APP_ID + 1 } }];
    gh.comments.push(...pasted);
    const target = { gh: fakeGitHub(gh), ref: { owner: "o", repo: "r" }, pull: 1, appId: APP_ID };

    await reportFailure(target, "aaaaaaa1", "first");
    await clearFailure(target);

    expect(gh.calls).toEqual(["issues.createComment", "issues.deleteComment"]);
    expect(gh.comments).toEqual(pasted);
  });
});
