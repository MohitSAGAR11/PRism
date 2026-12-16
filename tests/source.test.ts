import { describe, expect, it } from "vitest";
import type { GitHubClient } from "../src/github/client.js";
import { pullRequestSource } from "../src/review/source.js";

describe("pullRequestSource", () => {
  const gh = {
    pulls: {
      get: async () => ({
        data: {
          number: 1, title: "t", body: "", user: { login: "someone" },
          base: { sha: "base", repo: { full_name: "o/r" } }, head: { sha: "head", repo: { full_name: "fork/r" } },
        },
      }),
    },
    repos: {
      getContent: async ({ ref }: { ref: string }) => ({
        data: { type: "file", encoding: "base64", content: Buffer.from(`from ${ref}`).toString("base64") },
      }),
    },
  } as unknown as GitHubClient;

  it("can take the settings from the base branch while reviewing the head", async () => {
    const source = await pullRequestSource(gh, { owner: "o", repo: "r" }, 1, { configFromBase: true });
    expect(await source.readConfig(".github/ai-review.yml")).toBe("from base");
    expect(await source.readFile("a.ts")).toBe("from head");
  });

  it("takes them from the pull request otherwise", async () => {
    const source = await pullRequestSource(gh, { owner: "o", repo: "r" }, 1);
    expect(await source.readConfig(".github/ai-review.yml")).toBe("from head");
  });
});
