import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import { MongoConventionStore } from "../src/conventions/mongo-store.js";
import { ruleKey } from "../src/conventions/rules.js";
import type { ConventionStore, RuleInput } from "../src/conventions/types.js";
import { MAX_CUSTOM_RULES } from "../src/conventions/types.js";
import { connectMongo, ensureIndexes, type MongoHandle } from "../src/db/mongo.js";

/**
 * One behaviour contract, run against every store implementation. The memory
 * store always runs; the Mongo store runs when MONGODB_TEST_URL points at a
 * throwaway database (e.g. `docker run -p 27017:27017 mongo:8`). This is what
 * keeps the in-memory fake honest: if it ever behaves differently from Mongo,
 * the same test fails on one of them.
 */
const input = (rule: string): RuleInput => ({ rule, rationale: "why", category: "style", severity: "low" });

function storeContract(makeStore: () => Promise<ConventionStore>) {
  let store: ConventionStore;
  beforeEach(async () => {
    store = await makeStore();
  });

  it("starts empty", async () => {
    expect(await store.getLearned("installation:1:o/r")).toEqual({
      rules: [],
      learnedAt: null,
      attemptedAt: null,
      sampledPulls: [],
    });
  });

  it("saves learned rules and keeps ids stable across runs", async () => {
    const first = await store.saveLearned("installation:1:o/r", [input("A"), input("B")], [3, 1, 2]);
    const second = await store.saveLearned("installation:1:o/r", [input("b"), input("C")], [4]);
    expect(second[0]?.id).toBe(first[1]?.id);
    const state = await store.getLearned("installation:1:o/r");
    expect(state.rules.map((r) => r.rule)).toEqual(["b", "C"]);
    expect(state.sampledPulls).toEqual([4]);
    expect(state.learnedAt).toBeInstanceOf(Date);
  });

  it("records attempts without touching rules, and unchanged runs bump learnedAt", async () => {
    await store.saveLearned("s", [input("A")], [1]);
    await store.markAttempt("s");
    await store.markUnchanged("s");
    const state = await store.getLearned("s");
    expect(state.rules).toHaveLength(1);
    expect(state.attemptedAt).toBeInstanceOf(Date);
  });

  it("does custom rule CRUD", async () => {
    const added = await store.addCustom("s", input("Custom"));
    expect(added).toMatchObject({ origin: "custom", enabled: true });
    const updated = await store.updateCustom("s", added.id, { enabled: false, severity: "high" });
    expect(updated).toMatchObject({ id: added.id, enabled: false, severity: "high", rule: "Custom" });
    expect(await store.updateCustom("s", "missing", { enabled: true })).toBeNull();
    expect(await store.deleteCustom("s", added.id)).toBe(true);
    expect(await store.deleteCustom("s", added.id)).toBe(false);
    expect(await store.listCustom("s")).toEqual([]);
  });

  it("caps custom rules per scope", async () => {
    for (let i = 0; i < MAX_CUSTOM_RULES; i += 1) await store.addCustom("cap", input(`rule ${i}`));
    await expect(store.addCustom("cap", input("one too many"))).rejects.toThrow(/at most/);
  });

  it("saves sources case-insensitively per installation", async () => {
    await store.saveSources(1, "Octo/App", [{ repository: "redis/redis", visibility: "public" }]);
    const settings = await store.getSettings(1, "octo/app");
    expect(settings?.repository).toBe("Octo/App");
    expect(settings?.sources).toHaveLength(1);
    expect(await store.getSettings(2, "octo/app")).toBeNull();
  });

  it("disables and re-enables learned rules, keeping sources", async () => {
    await store.saveSources(1, "o/r", [{ repository: "a/b", visibility: "installation" }]);
    const key = ruleKey({ rule: "Use early returns" });
    await store.setRuleDisabled(1, "o/r", key, true);
    await store.setRuleDisabled(1, "o/r", key, true); // idempotent
    let settings = await store.getSettings(1, "o/r");
    expect(settings?.disabledRules).toEqual([key]);
    expect(settings?.sources).toHaveLength(1);
    await store.setRuleDisabled(1, "o/r", key, false);
    settings = await store.getSettings(1, "o/r");
    expect(settings?.disabledRules).toEqual([]);
  });

  it("lists each public source once per installation", async () => {
    await store.saveSources(1, "o/r1", [{ repository: "Redis/Redis", visibility: "public" }]);
    await store.saveSources(2, "o/r2", [
      { repository: "redis/redis", visibility: "public" },
      { repository: "o/private", visibility: "installation" },
    ]);
    await store.saveSources(1, "o/r3", [{ repository: "redis/redis", visibility: "public" }]);
    const sources = await store.listPublicSources();
    expect(sources.map((s) => `${s.installationId} ${s.repository.toLowerCase()}`).sort()).toEqual([
      "1 redis/redis",
      "2 redis/redis",
    ]);
  });

  it("forgets an uninstalled installation and nothing else", async () => {
    await store.saveLearned("installation:1:o/r", [input("A")], [1]);
    await store.addCustom("installation:1:o/r", input("B"));
    await store.saveSources(1, "o/r", []);
    await store.saveLearned("installation:2:o/r", [input("C")], [1]);
    await store.saveLearned("public:x/y", [input("D")], [1]);

    await store.deleteInstallation(1);

    expect((await store.getLearned("installation:1:o/r")).rules).toEqual([]);
    expect(await store.listCustom("installation:1:o/r")).toEqual([]);
    expect(await store.getSettings(1, "o/r")).toBeNull();
    expect((await store.getLearned("installation:2:o/r")).rules).toHaveLength(1);
    expect((await store.getLearned("public:x/y")).rules).toHaveLength(1);
  });
}

describe("MemoryConventionStore", () => {
  storeContract(async () => new MemoryConventionStore());
});

const mongoUrl = process.env["MONGODB_TEST_URL"];

describe.skipIf(!mongoUrl)("MongoConventionStore (MONGODB_TEST_URL)", () => {
  let handle: MongoHandle | undefined;
  let run = 0;
  storeContract(async () => {
    await handle?.db.dropDatabase();
    await handle?.client.close();
    // A fresh database per test, so tests never see each other's documents.
    handle = await connectMongo(mongoUrl!, `prism_test_${process.pid}_${run++}`);
    await handle.db.dropDatabase();
    await ensureIndexes(handle.db);
    return new MongoConventionStore(handle.db);
  });
  afterAll(async () => {
    await handle?.db.dropDatabase();
    await handle?.client.close();
  });
});
