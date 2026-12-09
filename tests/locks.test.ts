import { afterAll, describe, expect, it } from "vitest";
import { MemoryLocks, MongoLocks, type LockManager } from "../src/db/locks.js";
import { connectMongo, type MongoHandle } from "../src/db/mongo.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function lockContract(make: () => Promise<LockManager>) {
  it("lets one holder in at a time", async () => {
    const locks = await make();
    const first = await locks.acquire("learning:x", 60_000);
    expect(first).not.toBeNull();
    expect(await locks.acquire("LEARNING:X", 60_000)).toBeNull(); // names are case-insensitive
    await first!();
    expect(await locks.acquire("learning:x", 60_000)).not.toBeNull();
  });

  it("treats an expired lock as free, and the old holder cannot release the new one", async () => {
    const locks = await make();
    const stale = await locks.acquire("learning:y", 20);
    await sleep(40);
    const fresh = await locks.acquire("learning:y", 60_000);
    expect(fresh).not.toBeNull();
    await stale!(); // must not delete the fresh holder's lock
    expect(await locks.acquire("learning:y", 60_000)).toBeNull();
  });
}

describe("MemoryLocks", () => {
  lockContract(async () => new MemoryLocks());
});

const mongoUrl = process.env["MONGODB_TEST_URL"];

describe.skipIf(!mongoUrl)("MongoLocks (MONGODB_TEST_URL)", () => {
  const handles: MongoHandle[] = [];
  lockContract(async () => {
    const handle = await connectMongo(mongoUrl!, `prism_locks_${process.pid}_${handles.length}`);
    handles.push(handle);
    return new MongoLocks(handle.db);
  });
  afterAll(async () => {
    for (const h of handles) {
      await h.db.dropDatabase();
      await h.client.close();
    }
  });
});
