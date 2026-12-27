import { afterEach, describe, expect, it, vi } from "vitest";

/** The entry points only have to pass the flag on, so the review itself is faked. */
const run = vi.fn(async (_opts: { full?: boolean }) => {
  throw new Error("stop here");
});
const context = { eventName: "pull_request", payload: { action: "reopened", pull_request: { number: 1 } } };

vi.mock("../src/review/run.js", () => ({ run, reviewSource: vi.fn() }));
vi.mock("@actions/github", () => ({ context: { ...context, repo: { owner: "o", repo: "r" } } }));
vi.mock("@actions/core", () => ({
  getInput: (name: string) => ({ "api-key": "sk-test-0123456789abcdef", "github-token": "t" })[name] ?? "",
  getBooleanInput: () => false,
  setSecret: () => {},
  setFailed: () => {},
  info: () => {},
}));

afterEach(() => {
  vi.unstubAllEnvs();
  run.mockClear();
});

describe("asking for a full review", () => {
  it("the Action asks when the pull request was reopened", async () => {
    await import("../src/index.js");
    await vi.waitFor(() => expect(run).toHaveBeenCalled());

    expect(run.mock.calls[0]![0].full).toBe(true);
  });

  it.each([
    [["--full"], true],
    [[], false],
  ])("the command line passes %j on", async (flags, full) => {
    vi.stubEnv("GITHUB_TOKEN", "t");
    vi.stubEnv("PRISM_API_KEY", "sk-test-0123456789abcdef");
    const { main } = await import("../src/cli/main.js");

    await expect(main(["review", "o/r#1", "--post", "--model", "m", "--quiet", ...flags])).rejects.toThrow("stop here");

    expect(run.mock.calls[0]![0].full).toBe(full);
  });
});
