import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { COLLECTIONS, isDuplicateKeyError } from "./mongo.js";

/**
 * A lock shared by every backend instance, so two servers never learn the same
 * repository at the same time (two model calls for one result).
 *
 * `acquire` returns a release function, or null if someone else holds the lock.
 * A lock past its expiry counts as free, so a process that crashed while
 * holding one blocks others for at most `ttlMs`.
 */
export type Release = () => Promise<void>;

export interface LockManager {
  acquire(name: string, ttlMs: number): Promise<Release | null>;
}

interface LockDoc {
  _id: string;
  owner: string;
  expiresAt: Date;
}

export class MongoLocks implements LockManager {
  constructor(private readonly db: Db) {}

  private get locks() {
    return this.db.collection<LockDoc>(COLLECTIONS.locks);
  }

  async acquire(name: string, ttlMs: number): Promise<Release | null> {
    const _id = name.toLowerCase();
    const owner = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);

    try {
      // The unique _id means only one instance can insert it.
      await this.locks.insertOne({ _id, owner, expiresAt });
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      // Taken: steal it only if it has expired.
      const stolen = await this.locks.findOneAndUpdate(
        { _id, expiresAt: { $lte: now } },
        { $set: { owner, expiresAt } },
      );
      if (!stolen) return null;
    }

    // Delete only our own lock: if it expired and someone else took it, leave theirs.
    return async () => {
      await this.locks.deleteOne({ _id, owner });
    };
  }
}

/** Single-process equivalent, for tests and runs without MongoDB. */
export class MemoryLocks implements LockManager {
  private readonly held = new Map<string, { owner: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async acquire(name: string, ttlMs: number): Promise<Release | null> {
    const key = name.toLowerCase();
    const current = this.held.get(key);
    if (current && current.expiresAt > this.now()) return null;
    const owner = randomUUID();
    this.held.set(key, { owner, expiresAt: this.now() + ttlMs });
    return async () => {
      if (this.held.get(key)?.owner === owner) this.held.delete(key);
    };
  }
}
