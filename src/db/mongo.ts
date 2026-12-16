import { MongoClient, MongoServerError, type Db } from "mongodb";

/**
 * MongoDB connection and indexes.
 *
 * Why MongoDB: every record here is read and written whole, by one key (the
 * rules of one scope, the settings of one repository), with no joins. A
 * document per key fits that exactly, and Atlas has a free tier.
 *
 * Why indexes matter more than speed here: two webhooks can upsert the same
 * key at the same moment. Without a unique index both inserts succeed and you
 * get two documents for one repository, and reads return either one. With the
 * index, the second insert fails with a duplicate-key error and is retried as
 * an update (`withDuplicateRetry`).
 */

export const COLLECTIONS = {
  learned: "learned_rules",
  custom: "custom_rules",
  settings: "repo_settings",
  locks: "locks",
  accounts: "account_models",
} as const;

export interface MongoHandle {
  client: MongoClient;
  db: Db;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === 11000;
}

/**
 * Run an upsert; if a concurrent upsert inserted the same key first, run it
 * once more. The second attempt matches the document that now exists.
 */
export async function withDuplicateRetry<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return op();
  }
}

/**
 * learned_rules and custom_rules use the scope as `_id`, and account_models the
 * installation id, which makes them unique for free. Settings need a compound unique index; locks need a TTL index so a lock
 * left by a crashed process is deleted. `createIndex` is a no-op when the same
 * index already exists, so this runs on every start.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  await db
    .collection(COLLECTIONS.settings)
    .createIndex({ installationId: 1, repositoryKey: 1 }, { name: "installation_repo_unique", unique: true });
  await db
    .collection(COLLECTIONS.settings)
    .createIndex({ "sources.visibility": 1 }, { name: "sources_visibility" });
  await db
    .collection(COLLECTIONS.locks)
    .createIndex({ expiresAt: 1 }, { name: "expires_ttl", expireAfterSeconds: 0 });
}

/**
 * Connect, prove the server answers, create indexes. A failure is final for this
 * attempt; see app/supervisor.ts for the retry.
 */
export async function connectMongo(url: string, dbName: string): Promise<MongoHandle> {
  const client = new MongoClient(url, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.command({ ping: 1 });
    await ensureIndexes(db);
    return { client, db };
  } catch (err) {
    // The caller tries again with a new client; do not leave this one dialling.
    await client.close().catch(() => undefined);
    throw err;
  }
}
