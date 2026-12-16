/**
 * Client for the App-mode settings API.
 * Same origin, so the HttpOnly session cookie rides along. Every non-GET sends
 * `Content-Type: application/json`, DELETE included: the server's CSRF guard
 * answers 415 otherwise.
 */

export const CATEGORIES = ["bug", "edge-case", "performance", "security", "test-gap", "style"] as const;
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Severity = (typeof SEVERITIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  bug: "Bug",
  "edge-case": "Edge case",
  performance: "Performance",
  security: "Security",
  "test-gap": "Test gap",
  style: "Style",
};

export interface Installation {
  id: number;
  account: string;
  accountType: string;
  repositorySelection: string;
}

export interface Repo {
  id: number;
  fullName: string;
  private: boolean;
}

export interface TeamRule {
  id: string;
  rule: string;
  rationale: string;
  category: Category;
  severity: Severity;
  origin: "learned" | "custom";
  enabled: boolean;
}

export interface Source {
  repository: string;
  visibility: "installation" | "public";
}

export interface RepoSettings {
  repository: string;
  sources: Source[];
  rules: {
    custom: TeamRule[];
    own: TeamRule[];
    sources: Array<Source & { rules: TeamRule[] }>;
  };
  effectiveCount: number;
  learning: { learnedAt: string | null; attemptedAt: string | null; sampledPulls: number[] };
}

export type LearnOutcome =
  | { status: "learned"; rules: TeamRule[] }
  | { status: "unchanged"; rules: TeamRule[] }
  | { status: "skipped"; reason: string };

export interface ModelOption {
  id: string;
  contextLength: number;
}

export interface ModelSettings {
  /** A usable key is saved. Without one, nothing is reviewed. */
  configured: boolean;
  canEdit: boolean;
  reviewsPerDay: number;
  settings: {
    baseUrl: string;
    /** The key's last characters; empty for people who cannot change it. */
    keyHint: string;
    model: string;
    verifyModel: string;
    contextLength: number | null;
    updatedBy: string;
    updatedAt: string;
  } | null;
}

export interface SaveModel {
  baseUrl: string;
  /** Left out to keep the saved key. */
  apiKey?: string;
  model: string;
  verifyModel: string;
  contextLength?: number;
}

export interface NewRule {
  rule: string;
  rationale: string;
  category: Category;
  severity: Severity;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly missing: string[] = [],
  ) {
    super(message);
  }
}

interface ErrorBody {
  error?: { code?: string; message?: string; missing?: unknown };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/settings${path}`, {
      method,
      headers:
        method === "GET"
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, "network", "Could not reach the server. Check your connection and try again.");
  }
  if (res.status === 204) return undefined as T;
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const err = (parsed as ErrorBody | null)?.error;
    const missing = Array.isArray(err?.missing) ? err.missing.filter((m): m is string => typeof m === "string") : [];
    throw new ApiError(res.status, err?.code ?? "internal", err?.message ?? `The server answered ${res.status}.`, missing);
  }
  return (parsed as { data: T }).data;
}

const repoPath = (inst: number, repo: string): string => `/installations/${inst}/repos/${repo}`;

export const settingsApi = {
  installations: () => call<Installation[]>("GET", "/installations"),
  model: (inst: number) => call<ModelSettings>("GET", `/installations/${inst}/model`),
  saveModel: (inst: number, body: SaveModel) => call<ModelSettings>("PUT", `/installations/${inst}/model`, body),
  deleteModel: (inst: number) => call<void>("DELETE", `/installations/${inst}/model`),
  listModels: (inst: number, provider: { baseUrl: string; apiKey?: string }) =>
    call<ModelOption[]>("POST", `/installations/${inst}/model/list`, provider),
  repos: (inst: number) => call<Repo[]>("GET", `/installations/${inst}/repos`),
  repo: (inst: number, repo: string) => call<RepoSettings>("GET", repoPath(inst, repo)),
  saveSources: (inst: number, repo: string, sources: string[], allowPublic: boolean) =>
    call<{ sources: Source[] }>("PUT", `${repoPath(inst, repo)}/sources`, { sources, allowPublic }),
  addRule: (inst: number, repo: string, rule: NewRule) => call<TeamRule>("POST", `${repoPath(inst, repo)}/rules`, rule),
  patchRule: (inst: number, repo: string, id: string, patch: Partial<NewRule> & { enabled?: boolean }) =>
    call<TeamRule>("PATCH", `${repoPath(inst, repo)}/rules/${encodeURIComponent(id)}`, patch),
  deleteRule: (inst: number, repo: string, id: string) =>
    call<void>("DELETE", `${repoPath(inst, repo)}/rules/${encodeURIComponent(id)}`),
  toggleLearned: (inst: number, repo: string, rule: string, enabled: boolean) =>
    call<{ rule: string; enabled: boolean }>("PUT", `${repoPath(inst, repo)}/learned-rules`, { rule, enabled }),
  learn: (inst: number, repo: string) => call<LearnOutcome>("POST", `${repoPath(inst, repo)}/learn`, {}),
};

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong. Try again.";
}
