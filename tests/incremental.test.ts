import { describe, expect, it } from "vitest";
import { wantsFullReview } from "../src/review/incremental.js";
import {
  API_KEY,
  APP_ID,
  fakeGh,
  fakeModel,
  fakeProvider,
  fakePull,
  file,
  push,
  reviewOnce,
  type FakeModel,
  type FakePull,
} from "./helpers/fake-review.js";

const OUTSIDER = { user: { login: "author", type: "User" }, author_association: "NONE" };
const A = "src/a.ts";
const B = "src/b.ts";
const C = "src/c.ts";

async function reviewedOnce(flag: string[] = []): Promise<{ state: FakePull; model: FakeModel }> {
  const state = fakePull([file(A), file(B), file(C)]);
  const model = fakeModel();
  for (const path of flag) model.flag.add(path);
  await reviewOnce(state, model);
  model.calls.length = 0;
  return { state, model };
}

/** The paths the find pass was asked to review, over all its calls. */
const reviewed = (model: FakeModel): string[] =>
  model.calls
    .filter((c) => c.pass === "find")
    .flatMap((c) => [...c.user.matchAll(/<file path="([^"]+)"/g)].map((m) => m[1]!))
    .sort();

function rejectingInline(state: FakePull): ReturnType<typeof fakeGh> {
  const gh = fakeGh(state);
  gh.pulls.createReview = (async () => {
    throw new Error("422");
  }) as never;
  return gh;
}

const summaryOf = (state: FakePull): string => state.comments.at(-1)!.body;

describe("incremental review", () => {
  it("reviews only the file that changed since the last review", async () => {
    const { state, model } = await reviewedOnce();
    push(state, file(B, 2));

    const result = await reviewOnce(state, model);

    expect(reviewed(model)).toEqual([B]);
    expect(result.filesReviewed).toBe(1);
    expect(result.carried.paths).toEqual([A, C]);
    expect(summaryOf(state)).toContain("Re-reviewed 1 file");
    expect(summaryOf(state)).toContain("carried over 2 unchanged");
  });

  it("gives the model the other diffs as background", async () => {
    const { state, model } = await reviewedOnce();
    push(state, file(B, 2));

    await reviewOnce(state, model);

    const [find] = model.calls;
    expect(find!.user).toContain("<already_reviewed>");
    expect(find!.user).toContain("export const src_a_ts_0 = 1;");
  });

  it("carries on across several pushes", async () => {
    const { state, model } = await reviewedOnce();
    push(state, file(B, 2));
    await reviewOnce(state, model);
    model.calls.length = 0;
    push(state, file(C, 2));

    await reviewOnce(state, model);

    expect(reviewed(model)).toEqual([C]);
  });

  it("calls no model when nothing changed, and still records the new commit", async () => {
    const { state, model } = await reviewedOnce();
    push(state);

    await reviewOnce(state, model);

    expect(model.calls).toEqual([]);
    expect(summaryOf(state)).toContain(`ai-review:sha=${state.headSha}`);
  });

  it("keeps the findings of unchanged files in the summary and the score", async () => {
    const { state, model } = await reviewedOnce([A]);
    const before = /Quality score:\*\* (\d+)/.exec(summaryOf(state))![1];
    push(state, file(B, 2));

    const result = await reviewOnce(state, model);

    expect(result.carried.findings.map((f) => f.file)).toEqual([A]);
    expect(summaryOf(state)).toContain("Broken src/a.ts");
    expect(/Quality score:\*\* (\d+)/.exec(summaryOf(state))![1]).toBe(before);
    expect(summaryOf(state)).not.toContain("No blocking issues found");
  });

  it("works for the App, which is known by its id", async () => {
    const state = fakePull([file(A), file(B)]);
    state.viewer = null;
    const model = fakeModel();
    await reviewOnce(state, model, { appId: APP_ID });
    model.calls.length = 0;
    push(state, file(B, 2));

    await reviewOnce(state, model, { appId: APP_ID });

    expect(reviewed(model)).toEqual([B]);
  });
});

describe("what makes it review everything", () => {
  async function secondPush(state: FakePull, model: FakeModel, over = {}): Promise<string[]> {
    push(state, file(B, 2));
    await reviewOnce(state, model, over);
    return reviewed(model);
  }

  it("state forged by someone else", async () => {
    const { state, model } = await reviewedOnce();
    state.comments = state.comments.map((c) => ({ ...c, ...OUTSIDER, performed_via_github_app: undefined }));

    expect(await secondPush(state, model)).toEqual([A, B, C]);
  });

  it("state forged by someone else, in App mode", async () => {
    const { state, model } = await reviewedOnce();
    state.comments = state.comments.map((c) => ({ ...c, performed_via_github_app: { id: APP_ID + 1 } }));

    expect(await secondPush(state, model, { appId: APP_ID })).toEqual([A, B, C]);
  });

  it("a forged comment posted after the real one is ignored", async () => {
    const { state, model } = await reviewedOnce();
    const forged = state.comments[0]!.body;
    state.comments.push({ id: 99, body: forged, ...OUTSIDER });

    expect(await secondPush(state, model)).toEqual([B]);
    expect(state.comments.at(-1)!.body).toBe(forged);
  });

  it("a marker planted inside the bot's own comment, not at its end", async () => {
    const { state, model } = await reviewedOnce();
    state.comments = state.comments.map((c) => ({ ...c, body: `${c.body}\nquoted text` }));

    expect(await secondPush(state, model)).toEqual([A, B, C]);
  });

  it("an identity that cannot be established", async () => {
    const { state, model } = await reviewedOnce();
    state.viewer = null;

    expect(await secondPush(state, model)).toEqual([A, B, C]);
  });

  it("invalid state", async () => {
    const { state, model } = await reviewedOnce();
    state.comments = state.comments.map((c) => ({ ...c, body: c.body.replace(/state=\S+/, "state=bm90anNvbg") }));

    expect(await secondPush(state, model)).toEqual([A, B, C]);
  });

  it("changed config", async () => {
    const { state, model } = await reviewedOnce();

    expect(await secondPush(state, model, { inputs: { severityThreshold: "low" } })).toEqual([A, B, C]);
  });

  it("changed team rules", async () => {
    const { state, model } = await reviewedOnce();

    expect(await secondPush(state, model, { teamRules: "Never use var." })).toEqual([A, B, C]);
  });

  it("an explicit request", async () => {
    const { state, model } = await reviewedOnce();

    expect(await secondPush(state, model, { full: true })).toEqual([A, B, C]);
  });

  it("the switch turned off", async () => {
    const { state, model } = await reviewedOnce();

    expect(await secondPush(state, model, { inputs: { incremental: false } })).toEqual([A, B, C]);
    expect(summaryOf(state)).not.toContain("ai-review:state=");
  });

  it("a dry run", async () => {
    const { state, model } = await reviewedOnce();

    expect(await secondPush(state, model, { dryRun: true })).toEqual([A, B, C]);
  });
});

describe("files that were not really reviewed", () => {
  it("retries a file whose group failed", async () => {
    const state = fakePull([file("x/a.ts", 1, 2500), file("y/b.ts", 1, 2500)]);
    const model = fakeModel();
    model.breakOn.add("y/b.ts");
    const small = { provider: { baseUrl: "https://fake.example/v1", apiKey: API_KEY, contextLength: 100_000, fetch: (async () => new Response("{}")) as typeof fetch } };
    await reviewOnce(state, model, small);
    model.calls.length = 0;
    model.breakOn.clear();
    push(state);

    await reviewOnce(state, model, small);

    expect(reviewed(model)).toEqual(["y/b.ts"]);
  });

  it("retries a file skipped by the cap", async () => {
    const state = fakePull([file(A), file(B)]);
    const model = fakeModel();
    await reviewOnce(state, model, { inputs: { maxFiles: 1 } });
    model.calls.length = 0;
    push(state);

    await reviewOnce(state, model, { inputs: { maxFiles: 1 } });

    expect(reviewed(model)).toEqual([B]);
  });

  it("retries a file whose finding could not be verified", async () => {
    const state = fakePull([file("x/a.ts"), file("y/b.ts")]);
    const model = fakeModel();
    model.flag.add("x/a.ts").add("y/b.ts");
    let failed = false;
    const create = model.client.chat.completions.create.bind(model.client.chat.completions);
    model.client.chat.completions.create = (async (req: never) => {
      const user = (req as { messages: Array<{ content: string }> }).messages[1]!.content;
      if (!failed && user.startsWith("<finding>\nfile: x/a.ts")) {
        failed = true;
        throw new Error("verify model is down");
      }
      return create(req);
    }) as never;
    await reviewOnce(state, model);
    model.calls.length = 0;
    push(state);

    await reviewOnce(state, model);

    expect(reviewed(model)).toEqual(["x/a.ts"]);
  });
});

describe("repeat findings", () => {
  it("are checked again, so a fixed one stops applying", async () => {
    const { state, model } = await reviewedOnce([B]);
    push(state);
    model.refute = true;

    const result = await reviewOnce(state, model, { full: true });

    expect(model.calls.filter((c) => c.pass === "verify")).toHaveLength(1);
    expect(result.split.duplicates).toEqual([]);
    expect(summaryOf(state)).not.toContain("still apply");
    expect(summaryOf(state)).toContain("Quality score:** 100/100");
  });
});

describe("what the verifier is given of unchanged files", () => {
  async function verifyPrompt(files: string[], body: string): Promise<string> {
    const state = fakePull(files.map((path) => file(path)));
    const model = fakeModel();
    await reviewOnce(state, model);
    model.calls.length = 0;
    model.flag.add(files[0]!);
    model.body = body;
    push(state, file(files[0]!, 2));
    await reviewOnce(state, model);
    return model.calls.find((c) => c.pass === "verify")!.user;
  }
  const diffs = (user: string): string[] => [...user.matchAll(/<diff path="([^"]+)"/g)].map((m) => m[1]!);

  it("nothing, when the finding names none", async () => {
    expect(diffs(await verifyPrompt([A, B, C], "It is wrong."))).toEqual([]);
  });

  it("the diff of a file named by its path", async () => {
    expect(diffs(await verifyPrompt([A, B, C], `This breaks ${B}.`))).toEqual([B]);
  });

  it("the diff of a file named by a file name only one of them has", async () => {
    expect(diffs(await verifyPrompt([A, B, C], "The caller in c.ts now fails."))).toEqual([C]);
  });

  it("nothing for a file name two of them share, or one inside a longer name", async () => {
    const files = [A, "x/index.ts", "y/index.ts", "z/c.ts"];
    expect(diffs(await verifyPrompt(files, "See index.ts and abc.ts."))).toEqual([]);
  });

  it("asks the find pass to name the file it breaks", async () => {
    const { state, model } = await reviewedOnce();
    push(state, file(B, 2));
    await reviewOnce(state, model);

    expect(model.calls[0]!.user).toContain("name that file by its path");
  });
});

describe("the signature on the record", () => {
  const marker = /ai-review:state=([A-Za-z0-9_-]+)(\.[0-9a-f]+)?/;

  async function reviewedAfter(edit: (body: string) => string, over = {}): Promise<string[]> {
    const { state, model } = await reviewedOnce();
    state.comments = state.comments.map((c) => ({ ...c, body: edit(c.body) }));
    push(state, file(B, 2));
    await reviewOnce(state, model, over);
    return reviewed(model);
  }

  it("is required", async () => {
    expect(await reviewedAfter((body) => body.replace(marker, "ai-review:state=$1"))).toEqual([A, B, C]);
  });

  it("must match the record, whoever edited the bot's comment", async () => {
    const tamper = (body: string) =>
      body.replace(marker, (_, data: string, sig: string) => {
        const json = Buffer.from(data, "base64url").toString("utf8").replace(file(B).sha, file(B, 2).sha);
        return `ai-review:state=${Buffer.from(json).toString("base64url")}${sig}`;
      });

    expect(await reviewedAfter(tamper)).toEqual([A, B, C]);
  });

  it("is bound to the pull request and the repository", async () => {
    expect(await reviewedAfter((b) => b, { pull: 2 })).toEqual([A, B, C]);
    expect(await reviewedAfter((b) => b, { ref: { owner: "o", repo: "other" } })).toEqual([A, B, C]);
  });

  it("does not survive a changed key", async () => {
    const provider = fakeProvider({ apiKey: "sk-another-0123456789abcdef" });

    expect(await reviewedAfter((b) => b, { provider })).toEqual([A, B, C]);
  });

  it.each(["", "ollama"])("cannot be made with the key %j, so every file is reviewed", async (apiKey) => {
    const state = fakePull([file(A), file(B)]);
    const model = fakeModel();
    const local = { provider: fakeProvider({ apiKey }) };
    await reviewOnce(state, model, local);
    model.calls.length = 0;
    push(state, file(B, 2));

    await reviewOnce(state, model, local);

    expect(reviewed(model)).toEqual([A, B]);
    expect(summaryOf(state)).not.toContain("ai-review:state=");
  });

  it("never shows the key", async () => {
    const lines: string[] = [];
    const state = fakePull([file(A)]);
    await reviewOnce(state, fakeModel(), { log: (m) => lines.push(m) });

    expect(summaryOf(state)).toContain("ai-review:state=");
    expect(`${lines.join("\n")}${summaryOf(state)}`).not.toContain(API_KEY);
  });
});

describe("the summary comment", () => {
  it("stays one comment in App mode with the switch off", async () => {
    const state = fakePull([file(A)]);
    const model = fakeModel();
    const off = { appId: APP_ID, inputs: { incremental: false } };
    await reviewOnce(state, model, off);
    push(state, file(A, 2));

    await reviewOnce(state, model, off);

    expect(state.comments).toHaveLength(1);
  });

  it("keeps the state when inline placement is rejected", async () => {
    const state = fakePull([file(A), file(B)]);
    const model = fakeModel();
    model.flag.add(A);
    await reviewOnce(state, model, { gh: rejectingInline(state) });
    model.calls.length = 0;
    push(state, file(B, 2));

    await reviewOnce(state, model);

    expect(reviewed(model)).toEqual([B]);
  });
});

describe("wantsFullReview", () => {
  it("is incremental only for an ordinary pull request run", () => {
    expect(wantsFullReview("pull_request", "synchronize", 1)).toBe(false);
    expect(wantsFullReview("pull_request_target", "opened", 1)).toBe(false);
  });

  it("is full when somebody asked again", () => {
    expect(wantsFullReview("pull_request", "reopened", 1)).toBe(true);
    expect(wantsFullReview("pull_request", "synchronize", 2)).toBe(true);
    expect(wantsFullReview("issue_comment", "created", 1)).toBe(true);
    expect(wantsFullReview("workflow_dispatch", undefined, 1)).toBe(true);
  });
});
