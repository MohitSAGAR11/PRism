import type { Collection, Db } from "mongodb";
import { COLLECTIONS, withDuplicateRetry } from "../db/mongo.js";

/** One installation's model settings as stored: the key is always encrypted. */
export interface AccountRecord {
  installationId: number;
  baseUrl: string;
  sealedKey: string;
  /** Last characters of the key, so its owner can tell which one this is. */
  keyHint: string;
  model: string;
  verifyModel: string;
  contextLength?: number;
  /** GitHub login of whoever saved it. */
  updatedBy: string;
  updatedAt: Date;
}

export interface AccountStore {
  get(installationId: number): Promise<AccountRecord | null>;
  save(record: AccountRecord): Promise<void>;
  delete(installationId: number): Promise<void>;
}

/** For tests and local runs without MONGODB_URL: a restart forgets everything. */
export class MemoryAccountStore implements AccountStore {
  private readonly records = new Map<number, AccountRecord>();

  async get(installationId: number): Promise<AccountRecord | null> {
    const record = this.records.get(installationId);
    return record ? { ...record } : null;
  }

  async save(record: AccountRecord): Promise<void> {
    this.records.set(record.installationId, { ...record });
  }

  async delete(installationId: number): Promise<void> {
    this.records.delete(installationId);
  }
}

type AccountDocument = Omit<AccountRecord, "installationId"> & { _id: number };

export class MongoAccountStore implements AccountStore {
  private readonly accounts: Collection<AccountDocument>;

  constructor(db: Db) {
    this.accounts = db.collection<AccountDocument>(COLLECTIONS.accounts);
  }

  async get(installationId: number): Promise<AccountRecord | null> {
    const doc = await this.accounts.findOne({ _id: installationId });
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return { installationId: _id, ...rest };
  }

  async save(record: AccountRecord): Promise<void> {
    const { installationId, ...rest } = record;
    await withDuplicateRetry(() => this.accounts.replaceOne({ _id: installationId }, rest, { upsert: true }));
  }

  async delete(installationId: number): Promise<void> {
    await this.accounts.deleteOne({ _id: installationId });
  }
}
