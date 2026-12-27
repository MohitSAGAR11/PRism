import type { GitHubAppApi, InstalledRepo, InstallationInfo } from "../../src/github/app-auth.js";
import type { GitHubClient } from "../../src/github/client.js";

/**
 * A hand-rolled Octokit stand-in: only the methods the new code calls, backed
 * by plain arrays, recording every write. `paginate(fn, params)` just calls
 * `fn(params)` and returns its data, which is all the code under test needs.
 */
export interface FakeComment {
  id: number;
  body: string;
  /** The App that wrote it, as GitHub reports it. */
  performed_via_github_app?: { id: number };
}

export interface FakeState {
  pulls: Array<{ number: number; title: string; merged_at: string | null }>;
  files: Record<number, Array<{ filename: string; status: string; patch?: string }>>;
  comments: FakeComment[];
  /** The App this client belongs to. */
  appId: number;
  repo: { full_name: string; private: boolean } | null;
  /** What `pulls.get` answers for any pull request. */
  pull: { state: string; head: { sha: string } };
  calls: string[];
}

export function fakeState(over: Partial<FakeState> = {}): FakeState {
  return { pulls: [], files: {}, comments: [], appId: 99, repo: null, pull: { state: "open", head: { sha: "abcdef1234" } }, calls: [], ...over };
}

export function fakeGitHub(state: FakeState): GitHubClient {
  let nextId = 1000;
  const gh = {
    paginate: async (fn: (p: unknown) => Promise<{ data: unknown }>, params: unknown) => (await fn(params)).data,
    pulls: {
      get: async () => ({ data: state.pull }),
      list: async () => {
        state.calls.push("pulls.list");
        return { data: state.pulls };
      },
      listFiles: async (p: { pull_number: number }) => {
        state.calls.push(`pulls.listFiles#${p.pull_number}`);
        return { data: state.files[p.pull_number] ?? [] };
      },
    },
    issues: {
      listComments: async () => ({ data: state.comments }),
      createComment: async (p: { body: string }) => {
        state.calls.push("issues.createComment");
        state.comments.push({ id: nextId++, body: p.body, performed_via_github_app: { id: state.appId } });
        return { data: {} };
      },
      updateComment: async (p: { comment_id: number; body: string }) => {
        state.calls.push("issues.updateComment");
        state.comments = state.comments.map((c) => (c.id === p.comment_id ? { ...c, body: p.body } : c));
        return { data: {} };
      },
      deleteComment: async (p: { comment_id: number }) => {
        state.calls.push("issues.deleteComment");
        state.comments = state.comments.filter((c) => c.id !== p.comment_id);
        return { data: {} };
      },
    },
    repos: {
      get: async () => {
        if (!state.repo) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { data: state.repo };
      },
    },
  };
  return gh as unknown as GitHubClient;
}

/** A GitHub App whose installations and repositories are a plain map. */
export class FakeGitHubApp implements GitHubAppApi {
  readonly clientRequests: number[] = [];

  constructor(
    private readonly repos: Record<number, InstalledRepo[]>,
    private readonly client: GitHubClient = fakeGitHub(fakeState()),
  ) {}

  async installationClient(installationId: number): Promise<GitHubClient> {
    this.clientRequests.push(installationId);
    return this.client;
  }

  async installationRepos(installationId: number): Promise<InstalledRepo[]> {
    return this.repos[installationId] ?? [];
  }

  async installationIdFor(owner: string, repo: string): Promise<number | null> {
    const name = `${owner}/${repo}`.toLowerCase();
    for (const [id, list] of Object.entries(this.repos)) {
      if (list.some((r) => r.fullName.toLowerCase() === name)) return Number(id);
    }
    return null;
  }

  async describeInstallation(installationId: number): Promise<InstallationInfo> {
    return { id: installationId, account: `org-${installationId}`, accountType: "Organization", repositorySelection: "selected" };
  }
}
