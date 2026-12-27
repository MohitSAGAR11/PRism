import { createHash } from "node:crypto";
import type OpenAI from "openai";
import type { GitHubClient } from "../../src/github/client.js";
import type { ModelProvider } from "../../src/llm/provider.js";
import { run, type RunOptions, type RunResult } from "../../src/review/run.js";
import { estimateTokens } from "../../src/util/tokens.js";

/** A pull request and a model that both live in memory, for running whole reviews. */

export const BOT = "github-actions[bot]";
export const APP_ID = 7;
export const API_KEY = "sk-test-0123456789abcdef";

export interface FakeFile {
  path: string;
  content: string;
  /** Changing this is what a push that edits the file does to its blob. */
  sha: string;
  /** How many of its lines the pull request added. */
  added: number;
}

export interface FakeComment {
  id: number;
  body: string;
  user: { login: string; type?: string };
  author_association?: string;
  performed_via_github_app?: { id: number };
}

export interface FakePull {
  headSha: string;
  files: FakeFile[];
  comments: FakeComment[];
  inline: Array<Pick<FakeComment, "body" | "user" | "author_association">>;
  /** What GitHub says the author of the pull request is to the repository. */
  association?: string;
  /** The repository its branch lives in: `o/r` itself unless set, null once a fork is deleted. */
  headRepo?: string | null;
  /** Null when the token cannot say who it is. */
  viewer: string | null;
}

export function file(path: string, version = 1, lines = 5, added = 3): FakeFile {
  const body = Array.from({ length: lines }, (_, i) => `export const ${name(path)}_${i} = ${version};`);
  return withContent(path, body.join("\n"), added);
}

/** The blob SHA is git's own, as GitHub reports it. */
export function withContent(path: string, content: string, added = 3): FakeFile {
  const sha = createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0${content}`).digest("hex");
  return { path, content, sha, added };
}

const name = (path: string): string => path.replace(/\W/g, "_");

export function fakePull(files: FakeFile[]): FakePull {
  return { headSha: "head000001", files, comments: [], inline: [], viewer: BOT, association: "MEMBER" };
}

export function push(state: FakePull, ...changed: FakeFile[]): void {
  state.headSha = `head${String(Number(state.headSha.slice(4)) + 1).padStart(6, "0")}`;
  state.files = state.files.map((f) => changed.find((c) => c.path === f.path) ?? f);
}

const patchFor = (f: FakeFile): string => {
  const lines = f.content.split("\n").slice(0, f.added);
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
};

function headRepo({ headRepo: name = "o/r" }: FakePull) {
  return name === null ? null : { full_name: name, owner: { login: name.split("/")[0]! } };
}

const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });

const writtenBy = (login: string) =>
  login.endsWith("[bot]")
    ? { user: { login, type: "Bot" }, author_association: "NONE" }
    : { user: { login, type: "User" }, author_association: "COLLABORATOR" };

export function fakeGh(state: FakePull): GitHubClient {
  let nextId = 1;
  return {
    paginate: async (fn: (p: unknown) => Promise<{ data: unknown }>, params: unknown) => (await fn(params)).data,
    graphql: async () => {
      if (!state.viewer) throw new Error("Resource not accessible by integration");
      return { viewer: { login: state.viewer } };
    },
    pulls: {
      get: async () => ({
        data: {
          number: 1,
          title: "A change",
          body: "",
          state: "open",
          base: { sha: "base000000" },
          head: { sha: state.headSha, repo: headRepo(state) },
          user: { login: "author" },
          author_association: state.association,
          html_url: "https://github.com/o/r/pull/1",
        },
      }),
      listFiles: async () => ({
        data: state.files.map((f) => ({ filename: f.path, status: "added", sha: f.sha, patch: patchFor(f) })),
      }),
      listReviewComments: async () => ({ data: state.inline }),
      createReview: async (p: { comments: Array<{ body: string }> }) => {
        state.inline.push(...p.comments.map((c) => ({ body: c.body, ...writtenBy(state.viewer ?? BOT) })));
        return { data: {} };
      },
    },
    issues: {
      listComments: async () => ({ data: state.comments }),
      createComment: async (p: { body: string }) => {
        const login = state.viewer ?? BOT;
        state.comments.push({ id: nextId++, body: p.body, ...writtenBy(login), performed_via_github_app: { id: APP_ID } });
        return { data: {} };
      },
      updateComment: async (p: { comment_id: number; body: string }) => {
        state.comments = state.comments.map((c) => (c.id === p.comment_id ? { ...c, body: p.body } : c));
        return { data: {} };
      },
    },
    repos: {
      getContent: async (p: { path: string }) => {
        const found = state.files.find((f) => f.path === p.path);
        if (!found) throw notFound();
        const content = Buffer.from(found.content).toString("base64");
        return { data: { type: "file", size: found.content.length, content } };
      },
    },
  } as unknown as GitHubClient;
}

export interface FakeModel {
  client: OpenAI;
  calls: Array<{ pass: "find" | "verify"; user: string }>;
  inputTokens: () => number;
  /** Paths the find pass reports a finding in. */
  flag: Set<string>;
  /** Make the find call fail for any request that reviews this path. */
  breakOn: Set<string>;
  /** Make every verify call fail. */
  verifyDown: boolean;
  /** What a finding says, which is where it names another file. */
  body: string;
  /** Make the verify pass refute. */
  refute: boolean;
}

const reviewedPaths = (user: string): string[] => [...user.matchAll(/<file path="([^"]+)"/g)].map((m) => m[1]!);

const finding = (path: string, body: string) => ({
  file: path,
  line: 1,
  category: "bug",
  severity: "high",
  confidence: 0.9,
  title: `Broken ${path}`,
  body,
  failure_scenario: "Any call fails.",
  suggested_patch: null,
});

export function fakeModel(): FakeModel {
  let tokens = 0;
  const model: Omit<FakeModel, "client"> = {
    calls: [],
    inputTokens: () => tokens,
    flag: new Set(),
    breakOn: new Set(),
    verifyDown: false,
    body: "It is wrong.",
    refute: false,
  };
  const create = async (req: { messages: Array<{ content: string }> }) => {
    const [system = "", user = ""] = req.messages.map((m) => m.content);
    tokens += estimateTokens(system) + estimateTokens(user);
    const pass = user.startsWith("<finding>") ? "verify" : "find";
    model.calls.push({ pass, user });
    let answer: unknown;
    if (pass === "verify") {
      if (self.verifyDown) throw new Error("verify model is down");
      const conclusion = self.refute ? "finding_is_wrong" : "finding_is_correct";
      answer = { reason: "Looked.", conclusion, corrected_severity: null, corrected_confidence: null };
    } else {
      const paths = reviewedPaths(user);
      if (paths.some((p) => self.breakOn.has(p))) throw new Error("model is down");
      answer = { findings: paths.filter((p) => self.flag.has(p)).map((p) => finding(p, self.body)) };
    }
    return { model: "fake", choices: [{ message: { content: JSON.stringify(answer) } }] };
  };
  const self: FakeModel = Object.assign(model, { client: { chat: { completions: { create } } } as unknown as OpenAI });
  return self;
}

const provider: ModelProvider = {
  baseUrl: "https://fake.example/v1",
  apiKey: API_KEY,
  fetch: (async () => new Response(JSON.stringify({ data: [] }))) as typeof fetch,
};

export const fakeProvider = (over: Partial<ModelProvider> = {}): ModelProvider => ({ ...provider, ...over });

export function reviewOnce(state: FakePull, model: FakeModel, over: Partial<RunOptions> = {}): Promise<RunResult> {
  return run({
    gh: fakeGh(state),
    client: model.client,
    provider,
    ref: { owner: "o", repo: "r" },
    pull: 1,
    dryRun: false,
    ...over,
    inputs: { model: "fake", ...over.inputs },
  });
}
