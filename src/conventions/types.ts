import type { Category, Severity } from "../config.js";

/**
 * A team rule is one sentence the reviewer should enforce, e.g. "Wrap every
 * database call in a try/catch that logs the query name". Rules come from two
 * places:
 *
 *   learned - extracted by the model from a repository's merged pull requests.
 *             Rewritten on every learning run; never edited by hand.
 *   custom  - written by a maintainer in the settings API. Never touched by
 *             learning, so relearning cannot wipe them out.
 */
export interface TeamRule {
  /** Stable across learning runs while the rule text stays the same. */
  id: string;
  rule: string;
  rationale: string;
  category: Category;
  severity: Severity;
  origin: "learned" | "custom";
  enabled: boolean;
}

/** What the learning model (or a maintainer) supplies; ids and flags come later. */
export interface RuleInput {
  rule: string;
  rationale: string;
  category: Category;
  severity: Severity;
}

/** The learned rules stored for one scope, plus the bookkeeping that drives relearning. */
export interface LearnedState {
  rules: TeamRule[];
  /** Last successful run. */
  learnedAt: Date | null;
  /** Last run started, successful or not. Drives the retry backoff. */
  attemptedAt: Date | null;
  /** Merged PR numbers the rules came from, ascending. Same set => nothing new merged. */
  sampledPulls: number[];
}

/**
 * Another repository whose conventions apply to a target, e.g. an org-wide
 * "engineering-standards" repo, or a well-known public project.
 *   installation - the App is installed on it; read with the installation token.
 *   public       - not installed; read with a public, read-only client.
 */
export interface ConventionSource {
  repository: string;
  visibility: "installation" | "public";
}

/** Per-repository settings, owned by one installation. */
export interface RepoSettings {
  installationId: number;
  /** Canonical casing, for display. */
  repository: string;
  sources: ConventionSource[];
  /**
   * Learned rules turned off for this repository only, as normalized rule text
   * (see `ruleKey`). Stored here and not on the learned rules themselves,
   * because a public source's rules are shared by every installation using it.
   */
  disabledRules: string[];
  updatedAt: Date;
}

export type CustomRulePatch = Partial<Pick<TeamRule, "rule" | "rationale" | "category" | "severity" | "enabled">>;

/**
 * Storage, behind an interface so the rest of the code never imports MongoDB.
 * `MongoConventionStore` is the real one; `MemoryConventionStore` backs the
 * tests and local runs without a database.
 */
export interface ConventionStore {
  getLearned(scope: string): Promise<LearnedState>;
  /** Replace a scope's learned rules; returns them with ids and flags assigned. */
  saveLearned(scope: string, rules: RuleInput[], sampledPulls: number[]): Promise<TeamRule[]>;
  markAttempt(scope: string): Promise<void>;
  /** A run found the same merged PRs as last time: bump learnedAt, keep the rules. */
  markUnchanged(scope: string): Promise<void>;

  listCustom(scope: string): Promise<TeamRule[]>;
  addCustom(scope: string, rule: RuleInput): Promise<TeamRule>;
  updateCustom(scope: string, id: string, patch: CustomRulePatch): Promise<TeamRule | null>;
  deleteCustom(scope: string, id: string): Promise<boolean>;

  getSettings(installationId: number, repository: string): Promise<RepoSettings | null>;
  saveSources(installationId: number, repository: string, sources: ConventionSource[]): Promise<RepoSettings>;
  setRuleDisabled(installationId: number, repository: string, key: string, disabled: boolean): Promise<void>;

  /** Each public repository an installation uses as a source, once per installation. */
  listPublicSources(): Promise<PublicSource[]>;
  /** The App was uninstalled: drop everything that belonged to that installation. */
  deleteInstallation(installationId: number): Promise<void>;
}

export interface PublicSource {
  installationId: number;
  repository: string;
}

/** Upper bound on learned rules a repository may switch off. */
export const MAX_DISABLED_RULES = 500;
/** Upper bound on custom rules per repository; each one costs prompt tokens. */
export const MAX_CUSTOM_RULES = 100;
