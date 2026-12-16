import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { repoSetFingerprint } from "../src/account/access.js";
import { SecretBox } from "../src/account/crypto.js";
import { AccountService } from "../src/account/service.js";
import { MemoryAccountStore } from "../src/account/store.js";
import { settingsRoutes } from "../src/api/settings.js";
import { writeSession } from "../src/auth/session.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import type { LearningTriggers } from "../src/conventions/triggers.js";
import type { CheckResult } from "../src/llm/check.js";
import type { ModelProvider } from "../src/llm/provider.js";
import { FakeGitHubApp, fakeGitHub, fakeState } from "./helpers/fake-github.js";

const SECRET = "s".repeat(32);
const KEY = "sk-test-0123456789abcdef";
const PATH = "/api/settings/installations/1/model";
const BODY = { baseUrl: "https://models.test/v1", apiKey: KEY, model: "find", verifyModel: "verify" };

async function setup(opts: { adminIds?: number[]; check?: CheckResult; list?: () => Promise<never> } = {}) {
  const accounts = new AccountService(new MemoryAccountStore(), new SecretBox("k".repeat(32)), fetch);
  const onInstalled = vi.fn(async () => {});
  const checkModels = vi.fn(async (_p: ModelProvider, _m: string[]): Promise<CheckResult> => opts.check ?? { ok: true });
  const info = { contextLength: 1000, supportsStructuredOutputs: true, supportedParameters: [] };
  const listModels = vi.fn(opts.list ?? (async (_p: ModelProvider) => [{ id: "b", ...info }, { id: "a", ...info }]));
  const log = vi.fn();
  const app = new Hono();
  app.get("/login", async (c) => {
    await writeSession(c, SECRET, {
      userId: 1, login: "octocat", installationIds: [1], repoIds: [101],
      adminOf: { "1": repoSetFingerprint(opts.adminIds ?? [101, 102]) },
      signedInAt: Date.now(), exp: Date.now() + 60_000,
    });
    return c.text("ok");
  });
  app.route("/api/settings", settingsRoutes({
    github: new FakeGitHubApp({
      1: [{ id: 101, fullName: "octo/app", private: true }, { id: 102, fullName: "octo/pay", private: true }],
      2: [{ id: 201, fullName: "other/repo", private: true }],
    }),
    store: new MemoryConventionStore(),
    triggers: { onInstalled } as unknown as LearningTriggers,
    publicReader: fakeGitHub(fakeState()),
    accounts, listModels, checkModels, reviewsPerDay: 100, sessionSecret: SECRET, log,
  }));
  const cookie = (await app.request("/login")).headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    // Response bodies are checked field by field; `any` keeps that readable.
    return { status: res.status, text, body: (text ? JSON.parse(text) : {}) as any };
  };
  return { accounts, onInstalled, checkModels, listModels, log, call };
}

describe("model settings API", () => {
  it("tests the key, saves it, and never returns it", async () => {
    const t = await setup();
    const saved = await t.call("PUT", PATH, BODY);
    expect(saved.status).toBe(200);
    expect(t.checkModels.mock.calls[0]![1]).toEqual(["find", "verify"]);

    const read = await t.call("GET", PATH);
    expect(read.body.data).toMatchObject({
      configured: true,
      canEdit: true,
      settings: { baseUrl: BODY.baseUrl, keyHint: "cdef", model: "find", verifyModel: "verify", updatedBy: "octocat" },
    });
    for (const text of [saved.text, read.text, JSON.stringify(t.log.mock.calls)]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain("sealed");
    }
  });

  it("starts the learning that had to wait, the first time only", async () => {
    const t = await setup();
    await t.call("PUT", PATH, BODY);
    await t.call("PUT", PATH, { ...BODY, model: "other" });
    expect(t.onInstalled).toHaveBeenCalledTimes(1);
    expect(t.onInstalled).toHaveBeenCalledWith(1, ["octo/app", "octo/pay"]);
  });

  it("saves nothing when a model does not work", async () => {
    const t = await setup({ check: { ok: false, model: "find", reason: "the model provider rejected the API key." } });
    const res = await t.call("PUT", PATH, BODY);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe("find did not work: the model provider rejected the API key.");
    expect(await t.accounts.models(1)).toBeNull();
  });

  it("keeps the saved key for the same address, and asks for it again at a new one", async () => {
    const t = await setup();
    await t.call("PUT", PATH, BODY);
    const { apiKey: _, ...keyless } = BODY;
    expect((await t.call("PUT", PATH, { ...keyless, model: "new" })).status).toBe(200);
    expect((await t.accounts.models(1))?.provider.apiKey).toBe(KEY);

    const before = t.checkModels.mock.calls.length;
    const moved = await t.call("PUT", PATH, { ...keyless, baseUrl: "https://evil.test/v1" });
    expect(moved.status).toBe(400);
    expect((await t.call("POST", `${PATH}/list`, { baseUrl: "https://evil.test/v1" })).status).toBe(400);
    expect(t.checkModels.mock.calls).toHaveLength(before);
    expect(t.listModels).not.toHaveBeenCalled();
  });

  it("lets others look but not touch, and not see the key hint", async () => {
    const t = await setup({ adminIds: [101] }); // not an admin of octo/pay
    await t.accounts.save(1, BODY, "owner");
    const read = await t.call("GET", PATH);
    expect(read.body.data).toMatchObject({ configured: true, canEdit: false, settings: { keyHint: "" } });
    for (const [method, path, body] of [["PUT", PATH, BODY], ["POST", `${PATH}/list`, BODY], ["DELETE", PATH, undefined]] as const) {
      expect((await t.call(method, path, body)).status).toBe(403);
    }
    expect(await t.accounts.models(1)).not.toBeNull();
  });

  it("refuses installations outside the session", async () => {
    const t = await setup();
    expect((await t.call("GET", "/api/settings/installations/2/model")).status).toBe(403);
    expect((await t.call("PUT", "/api/settings/installations/2/model", BODY)).status).toBe(403);
  });

  it("lists models in order, and explains a failure without the provider's text", async () => {
    const t = await setup();
    const ok = await t.call("POST", `${PATH}/list`, { baseUrl: BODY.baseUrl, apiKey: KEY });
    expect(ok.body.data.map((m: { id: string }) => m.id)).toEqual(["a", "b"]);

    const bad = await setup({ list: async () => Promise.reject(new Error("401 account 1234 is closed")) });
    const res = await bad.call("POST", `${PATH}/list`, { baseUrl: BODY.baseUrl, apiKey: KEY });
    expect(res.status).toBe(422);
    expect(res.text).not.toContain("1234");
  });

  it.each([
    { ...BODY, baseUrl: "http://models.test/v1" },
    { ...BODY, apiKey: "line\nbreak" },
    { ...BODY, model: "" },
    { ...BODY, extra: 1 },
  ])("rejects bad input %#", async (body) => {
    const t = await setup();
    expect((await t.call("PUT", PATH, body)).status).toBe(400);
  });

  it("deletes the key", async () => {
    const t = await setup();
    await t.call("PUT", PATH, BODY);
    expect((await t.call("DELETE", PATH)).status).toBe(204);
    expect((await t.call("GET", PATH)).body.data).toMatchObject({ configured: false, settings: null });
  });

  it("limits how often it calls addresses people type in", async () => {
    const t = await setup();
    let last = 0;
    for (let i = 0; i < 41; i += 1) last = (await t.call("POST", `${PATH}/list`, { baseUrl: BODY.baseUrl, apiKey: KEY })).status;
    expect(last).toBe(429);
  });
});
