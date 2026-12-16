import { randomUUID } from "node:crypto";
import type { Db, Filter } from "mongodb";
import { COLLECTIONS, isDuplicateKeyError, withDuplicateRetry } from "../db/mongo.js";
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

/** One document per scope; the scope is the `_id`. */
interface LearnedDoc {
  _id: string;
  rules: TeamRule[];
  learnedAt: Date | null;
  attemptedAt: Date | null;
  sampledPulls: number[];
}

/** Custom rules live apart from learned ones, so relearning can never overwrite them. */
interface CustomDoc {
  _id: string;
  rules: TeamRule[];
}

interface SettingsDoc extends RepoSettings {
  /** Lowercased `repository`; what the unique index and lookups use. */
  repositoryKey: string;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toSettings(doc: SettingsDoc): RepoSettings {
  return {
    installationId: doc.installationId,
    repository: doc.repository,
    sources: doc.sources ?? [],
    disabledRules: doc.disabledRules ?? [],
    updatedAt: doc.updatedAt,
  };
}

export class MongoConventionStore implements ConventionStore {
  constructor(
    private readonly db: Db,
    private readonly newId: () => string = randomUUID,
  ) {}

  private get learned() {
    return this.db.collection<LearnedDoc>(COLLECTIONS.learned);
  }
  private get custom() {
    return this.db.collection<CustomDoc>(COLLECTIONS.custom);
  }
  private get settings() {
    return this.db.collection<SettingsDoc>(COLLECTIONS.settings);
  }

  async getLearned(scope: string): Promise<LearnedState> {
    const doc = await this.learned.findOne({ _id: scope });
    return {
      rules: doc?.rules ?? [],
      learnedAt: doc?.learnedAt ?? null,
      attemptedAt: doc?.attemptedAt ?? null,
      sampledPulls: doc?.sampledPulls ?? [],
    };
  }

  async saveLearned(scope: string, rules: RuleInput[], sampledPulls: number[]): Promise<TeamRule[]> {
    // Read-merge-write is safe here because learning holds a lock per scope.
    const previous = await this.getLearned(scope);
    const merged = mergeLearned(previous.rules, rules, this.newId);
    await withDuplicateRetry(() =>
      this.learned.updateOne(
        { _id: scope },
        {
          $set: { rules: merged, learnedAt: new Date(), sampledPulls: [...sampledPulls].sort((a, b) => a - b) },
          $setOnInsert: { attemptedAt: null },
        },
        { upsert: true },
      ),
    );
    return merged;
  }

  async markAttempt(scope: string): Promise<void> {
    await withDuplicateRetry(() =>
      this.learned.updateOne(
        { _id: scope },
        {
          $set: { attemptedAt: new Date() },
          $setOnInsert: { rules: [], learnedAt: null, sampledPulls: [] },
        },
        { upsert: true },
      ),
    );
  }

  async markUnchanged(scope: string): Promise<void> {
    await this.learned.updateOne({ _id: scope }, { $set: { learnedAt: new Date() } });
  }

  async listCustom(scope: string): Promise<TeamRule[]> {
    const doc = await this.custom.findOne({ _id: scope });
    return doc?.rules ?? [];
  }

  /**
   * Atomic cap: the filter only matches a document whose array has no element
   * at index MAX-1, i.e. fewer than MAX rules. A full document does not match,
   * so the upsert tries to insert a second document with the same _id and gets
   * a duplicate-key error, which means "full".
   */
  async addCustom(scope: string, input: RuleInput): Promise<TeamRule> {
    const rule = newCustomRule(input, this.newId);
    const notFull = { _id: scope, [`rules.${MAX_CUSTOM_RULES - 1}`]: { $exists: false } } as Filter<CustomDoc>;
    const push = () => this.custom.updateOne(notFull, { $push: { rules: rule } }, { upsert: true });
    try {
      await withDuplicateRetry(push);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new Error(`A repository can have at most ${MAX_CUSTOM_RULES} custom rules.`);
      }
      throw err;
    }
    return rule;
  }

  /**
   * Sets only the changed fields of the one matching rule, in one update.
   * Writing the whole array back would lose a concurrent edit to another rule.
   */
  async updateCustom(scope: string, id: string, patch: CustomRulePatch): Promise<TeamRule | null> {
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) fields[`rules.$[target].${key}`] = value;
    }
    if (Object.keys(fields).length === 0) {
      return (await this.listCustom(scope)).find((r) => r.id === id) ?? null;
    }
    const doc = await this.custom.findOneAndUpdate(
      { _id: scope, "rules.id": id },
      { $set: fields },
      { arrayFilters: [{ "target.id": id }], returnDocument: "after" },
    );
    return doc?.rules.find((r) => r.id === id) ?? null;
  }

  async deleteCustom(scope: string, id: string): Promise<boolean> {
    const result = await this.custom.updateOne({ _id: scope }, { $pull: { rules: { id } } });
    return result.modifiedCount > 0;
  }

  async getSettings(installationId: number, repository: string): Promise<RepoSettings | null> {
    const doc = await this.settings.findOne({ installationId, repositoryKey: repository.toLowerCase() });
    return doc ? toSettings(doc) : null;
  }

  async saveSources(installationId: number, repository: string, sources: ConventionSource[]): Promise<RepoSettings> {
    const doc = await withDuplicateRetry(() =>
      this.settings.findOneAndUpdate(
        { installationId, repositoryKey: repository.toLowerCase() },
        {
          $set: { repository, sources, updatedAt: new Date() },
          $setOnInsert: { disabledRules: [] },
        },
        { upsert: true, returnDocument: "after" },
      ),
    );
    if (!doc) throw new Error("Saving repository settings returned no document.");
    return toSettings(doc);
  }

  async setRuleDisabled(installationId: number, repository: string, key: string, disabled: boolean): Promise<void> {
    const repositoryKey = repository.toLowerCase();
    if (!disabled) {
      await this.settings.updateOne({ installationId, repositoryKey }, { $pull: { disabledRules: key } });
      return;
    }
    // Same atomic-cap trick as addCustom: already listed, or room for one more.
    const filter = {
      installationId,
      repositoryKey,
      $or: [{ disabledRules: key }, { [`disabledRules.${MAX_DISABLED_RULES - 1}`]: { $exists: false } }],
    } as Filter<SettingsDoc>;
    const add = () =>
      this.settings.updateOne(
        filter,
        {
          $addToSet: { disabledRules: key },
          $set: { updatedAt: new Date() },
          $setOnInsert: { repository, sources: [] },
        },
        { upsert: true },
      );
    try {
      await withDuplicateRetry(add);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new Error(`A repository can disable at most ${MAX_DISABLED_RULES} learned rules.`);
      }
      throw err;
    }
  }

  async listPublicSources(): Promise<PublicSource[]> {
    const rows = await this.settings
      .aggregate<{ _id: { installationId: number }; repository: string }>([
        { $unwind: "$sources" },
        { $match: { "sources.visibility": "public" } },
        {
          $group: {
            _id: { installationId: "$installationId", key: { $toLower: "$sources.repository" } },
            repository: { $first: "$sources.repository" },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray();
    return rows.map((r) => ({ installationId: r._id.installationId, repository: r.repository }));
  }

  async deleteInstallation(installationId: number): Promise<void> {
    const prefix = new RegExp("^" + escapeRegex(installationPrefix(installationId)));
    await Promise.all([
      this.learned.deleteMany({ _id: prefix }),
      this.custom.deleteMany({ _id: prefix }),
      this.settings.deleteMany({ installationId }),
    ]);
  }
}
