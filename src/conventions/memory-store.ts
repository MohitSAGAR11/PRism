import { randomUUID } from "node:crypto";
import { mergeLearned, newCustomRule } from "./rules.js";
import { installationPrefix } from "./scopes.js";
import {
  MAX_CUSTOM_RULES,
  MAX_DISABLED_RULES,
  type ConventionSource,
  type ConventionStore,
  type CustomRulePatch,
  type LearnedState,
  type PublicSource,
  type RepoSettings,
  type RuleInput,
  type TeamRule,
} from "./types.js";

const EMPTY: LearnedState = { rules: [], learnedAt: null, attemptedAt: null, sampledPulls: [] };

function settingsKey(installationId: number, repository: string): string {
  return `${installationId}:${repository.toLowerCase()}`;
}

/**
 * In-process store. Used by the tests and by local runs without MONGODB_URL.
 * Same behaviour as the Mongo store, minus persistence: a restart forgets
 * everything. Returns copies so callers can never mutate stored state.
 */
export class MemoryConventionStore implements ConventionStore {
  private readonly learned = new Map<string, LearnedState>();
  private readonly custom = new Map<string, TeamRule[]>();
  private readonly settings = new Map<string, RepoSettings>();

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {}

  async getLearned(scope: string): Promise<LearnedState> {
    const s = this.learned.get(scope) ?? EMPTY;
    return { ...s, rules: [...s.rules], sampledPulls: [...s.sampledPulls] };
  }

  async saveLearned(scope: string, rules: RuleInput[], sampledPulls: number[]): Promise<TeamRule[]> {
    const previous = this.learned.get(scope) ?? EMPTY;
    const merged = mergeLearned(previous.rules, rules, this.newId);
    this.learned.set(scope, {
      ...previous,
      rules: merged,
      learnedAt: this.now(),
      sampledPulls: [...sampledPulls].sort((a, b) => a - b),
    });
    return merged;
  }

  async markAttempt(scope: string): Promise<void> {
    const previous = this.learned.get(scope) ?? EMPTY;
    this.learned.set(scope, { ...previous, attemptedAt: this.now() });
  }

  async markUnchanged(scope: string): Promise<void> {
    const previous = this.learned.get(scope);
    if (previous) this.learned.set(scope, { ...previous, learnedAt: this.now() });
  }

  async listCustom(scope: string): Promise<TeamRule[]> {
    return [...(this.custom.get(scope) ?? [])];
  }

  async addCustom(scope: string, input: RuleInput): Promise<TeamRule> {
    const existing = this.custom.get(scope) ?? [];
    if (existing.length >= MAX_CUSTOM_RULES) {
      throw new Error(`A repository can have at most ${MAX_CUSTOM_RULES} custom rules.`);
    }
    const rule = newCustomRule(input, this.newId);
    this.custom.set(scope, [...existing, rule]);
    return rule;
  }

  async updateCustom(scope: string, id: string, patch: CustomRulePatch): Promise<TeamRule | null> {
    const existing = this.custom.get(scope) ?? [];
    const target = existing.find((r) => r.id === id);
    if (!target) return null;
    const updated: TeamRule = { ...target, ...stripUndefined(patch) };
    this.custom.set(scope, existing.map((r) => (r.id === id ? updated : r)));
    return updated;
  }

  async deleteCustom(scope: string, id: string): Promise<boolean> {
    const existing = this.custom.get(scope) ?? [];
    const kept = existing.filter((r) => r.id !== id);
    this.custom.set(scope, kept);
    return kept.length !== existing.length;
  }

  async getSettings(installationId: number, repository: string): Promise<RepoSettings | null> {
    const s = this.settings.get(settingsKey(installationId, repository));
    return s ? { ...s, sources: [...s.sources], disabledRules: [...s.disabledRules] } : null;
  }

  async saveSources(installationId: number, repository: string, sources: ConventionSource[]): Promise<RepoSettings> {
    const key = settingsKey(installationId, repository);
    const next: RepoSettings = {
      installationId,
      repository,
      sources: [...sources],
      disabledRules: this.settings.get(key)?.disabledRules ?? [],
      updatedAt: this.now(),
    };
    this.settings.set(key, next);
    return { ...next };
  }

  async setRuleDisabled(installationId: number, repository: string, key: string, disabled: boolean): Promise<void> {
    const k = settingsKey(installationId, repository);
    const current = this.settings.get(k) ?? {
      installationId,
      repository,
      sources: [],
      disabledRules: [],
      updatedAt: this.now(),
    };
    const has = current.disabledRules.includes(key);
    if (disabled && !has && current.disabledRules.length >= MAX_DISABLED_RULES) {
      throw new Error(`A repository can disable at most ${MAX_DISABLED_RULES} learned rules.`);
    }
    const disabledRules = disabled
      ? has ? current.disabledRules : [...current.disabledRules, key]
      : current.disabledRules.filter((r) => r !== key);
    this.settings.set(k, { ...current, disabledRules, updatedAt: this.now() });
  }

  async listPublicSources(): Promise<PublicSource[]> {
    const found = new Map<string, PublicSource>();
    for (const [key, s] of this.settings) {
      const installationId = Number(key.slice(0, key.indexOf(":")));
      for (const { repository, visibility } of s.sources) {
        const id = settingsKey(installationId, repository);
        if (visibility === "public" && !found.has(id)) found.set(id, { installationId, repository });
      }
    }
    return [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, source]) => source);
  }

  async deleteInstallation(installationId: number): Promise<void> {
    const prefix = installationPrefix(installationId);
    for (const key of [...this.learned.keys()]) if (key.startsWith(prefix)) this.learned.delete(key);
    for (const key of [...this.custom.keys()]) if (key.startsWith(prefix)) this.custom.delete(key);
    for (const [key, s] of [...this.settings.entries()]) {
      if (s.installationId === installationId) this.settings.delete(key);
    }
  }
}

function stripUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}
