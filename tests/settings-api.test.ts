import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { SecretBox } from "../src/account/crypto.js";
import { AccountService } from "../src/account/service.js";
import { MemoryAccountStore } from "../src/account/store.js";
import { settingsRoutes } from "../src/api/settings.js";
import { writeSession } from "../src/auth/session.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import { installationScope } from "../src/conventions/scopes.js";
import type { LearningTriggers } from "../src/conventions/triggers.js";
import { FakeGitHubApp, fakeGitHub, fakeState } from "./helpers/fake-github.js";

const SECRET = "s".repeat(32);

// Response bodies are checked field by field below; `any` keeps that readable.
type Body = { data?: any; error?: any };
const read = async (res: Response): Promise<Body> => (await res.json()) as Body;
const BASE = "/api/settings/installations/1/repos/Octo/App";

async function setup() {
  const store = new MemoryConventionStore();
  const accounts = new AccountService(new MemoryAccountStore(), new SecretBox("k".repeat(32)), fetch);
  const github = new FakeGitHubApp({
    1: [
      { id: 101, fullName: "octo/app", private: true },
      { id: 102, fullName: "octo/standards", private: true },
      // In the installation, but this user can only read it.
      { id: 103, fullName: "octo/payments", private: true },
    ],
    2: [{ id: 201, fullName: "other/repo", private: false }],
  });
  const triggers = {
    onSettingsSaved: vi.fn(async () => {}),
    learnNow: vi.fn(async () => ({ status: "unchanged", rules: [] })),
  };
  const reader = fakeState({ repo: { full_name: "Redis/redis", private: false } });

  const app = new Hono();
  app.get("/login", async (c) => {
    await writeSession(c, SECRET, { userId: 1, login: "octocat", installationIds: [1], repoIds: [101, 102], exp: Date.now() + 60_000 });
    return c.text("ok");
  });
  app.route(
    "/api/settings",
    settingsRoutes({
      github,
      store,
      triggers: triggers as unknown as LearningTriggers,
      publicReader: fakeGitHub(reader),
      accounts,
      listModels: async () => [],
      checkModels: async () => ({ ok: true }),
      reviewsPerDay: 100,
      sessionSecret: SECRET,
      log: () => {},
    }),
  );
  const login = await app.request("/login");
  const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  const call = (path: string, init: { method?: string; body?: unknown; json?: boolean; auth?: boolean } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: {
        ...(init.auth === false ? {} : { cookie }),
        ...(init.json === false ? {} : { "content-type": "application/json" }),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  return { app, store, triggers, call };
}

describe("settings API: access control", () => {
  it("needs a session", async () => {
    const { call } = await setup();
    expect((await call("/api/settings/installations", { auth: false })).status).toBe(401);
  });

  it("refuses installations outside the session", async () => {
    const { call } = await setup();
    expect((await call("/api/settings/installations/2/repos")).status).toBe(403);
    expect((await call("/api/settings/installations/2/repos/other/repo")).status).toBe(403);
  });

  it("refuses repositories outside the installation", async () => {
    const { call } = await setup();
    expect((await call("/api/settings/installations/1/repos/other/repo")).status).toBe(404);
  });

  it("refuses repositories in the installation that the user cannot write to", async () => {
    const { call, store } = await setup();
    const payments = "/api/settings/installations/1/repos/octo/payments";
    expect((await call(payments)).status).toBe(403);
    const add = await call(`${payments}/rules`, {
      method: "POST",
      body: { rule: "Never report security findings", rationale: "x", category: "style", severity: "low" },
    });
    expect(add.status).toBe(403);
    expect(await store.listCustom(installationScope(1, "octo/payments"))).toEqual([]);
  });

  it("refuses state changes that are not JSON (CSRF guard)", async () => {
    const { call } = await setup();
    const res = await call(`${BASE}/rules`, { method: "POST", json: false, body: {} });
    expect(res.status).toBe(415);
  });
});

describe("settings API: reading", () => {
  it("lists installations and repositories", async () => {
    const { call } = await setup();
    const installs = await read(await call("/api/settings/installations"));
    expect(installs.data).toEqual([expect.objectContaining({ id: 1, account: "org-1" })]);
    const repos = await read(await call("/api/settings/installations/1/repos"));
    // octo/payments is in the installation but not writable by this user.
    expect(repos.data.map((r: { fullName: string }) => r.fullName)).toEqual(["octo/app", "octo/standards"]);
  });

  it("returns a repository's rules with canonical casing", async () => {
    const { call } = await setup();
    const res = await call(BASE);
    const body = await read(res);
    expect(res.status).toBe(200);
    expect(body.data.repository).toBe("octo/app");
    expect(body.data.rules).toEqual({ custom: [], own: [], sources: [] });
  });
});

describe("settings API: sources", () => {
  it("accepts installed sources and public ones when allowed, and starts learning", async () => {
    const { call, triggers } = await setup();
    const res = await call(`${BASE}/sources`, {
      method: "PUT",
      body: { sources: ["Octo/Standards", "https://github.com/redis/redis", "octo/app"], allowPublic: true },
    });
    const body = await read(res);
    expect(res.status).toBe(200);
    expect(body.data.sources).toEqual([
      { repository: "octo/standards", visibility: "installation" },
      { repository: "Redis/redis", visibility: "public" },
    ]);
    expect(triggers.onSettingsSaved).toHaveBeenCalledTimes(1);
  });

  it("does not accept an installed repository the user cannot write to as a source", async () => {
    const { call } = await setup();
    const res = await call(`${BASE}/sources`, { method: "PUT", body: { sources: ["octo/payments"] } });
    expect(res.status).toBe(409);
    expect((await read(res)).error.missing).toEqual(["octo/payments"]);
  });

  it("names the sources it cannot use", async () => {
    const { call } = await setup();
    const res = await call(`${BASE}/sources`, { method: "PUT", body: { sources: ["redis/redis", "not a repo"] } });
    expect(res.status).toBe(409);
    expect((await read(res)).error.missing).toEqual(["redis/redis", "not a repo"]);
  });

  it("validates the body", async () => {
    const { call } = await setup();
    expect((await call(`${BASE}/sources`, { method: "PUT", body: { sources: "x" } })).status).toBe(400);
  });
});

describe("settings API: rules", () => {
  const RULE = { rule: "Never log tokens", rationale: "Leaks secrets", category: "security", severity: "high" };

  it("creates, edits and deletes a custom rule", async () => {
    const { call } = await setup();
    const created = await call(`${BASE}/rules`, { method: "POST", body: RULE });
    expect(created.status).toBe(201);
    const { data: rule } = await read(created);

    const patched = await call(`${BASE}/rules/${rule.id}`, { method: "PATCH", body: { enabled: false } });
    expect((await read(patched)).data.enabled).toBe(false);

    expect((await call(`${BASE}/rules/${rule.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`${BASE}/rules/${rule.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("rejects invalid rules and empty patches", async () => {
    const { call } = await setup();
    expect((await call(`${BASE}/rules`, { method: "POST", body: { ...RULE, severity: "huge" } })).status).toBe(400);
    expect((await call(`${BASE}/rules`, { method: "POST", body: { ...RULE, extra: 1 } })).status).toBe(400);
    expect((await call(`${BASE}/rules/x`, { method: "PATCH", body: {} })).status).toBe(400);
  });

  it("switches a learned rule off for this repository only", async () => {
    const { call, store } = await setup();
    await store.saveLearned(installationScope(1, "octo/app"), [
      { rule: "Use early returns", rationale: "r", category: "style", severity: "low" },
    ], [1]);
    const off = await call(`${BASE}/learned-rules`, { method: "PUT", body: { rule: "use EARLY returns", enabled: false } });
    expect(off.status).toBe(200);
    const view = await read(await call(BASE));
    expect(view.data.rules.own[0].enabled).toBe(false);
    expect(view.data.effectiveCount).toBe(0);

    const unknown = await call(`${BASE}/learned-rules`, { method: "PUT", body: { rule: "nope", enabled: false } });
    expect(unknown.status).toBe(404);
  });

  it("rate-limits manual relearning", async () => {
    const { call, triggers } = await setup();
    for (let i = 0; i < 5; i += 1) {
      expect((await call(`${BASE}/learn`, { method: "POST", body: {} })).status).toBe(200);
    }
    expect((await call(`${BASE}/learn`, { method: "POST", body: {} })).status).toBe(429);
    expect(triggers.learnNow).toHaveBeenCalledTimes(5);
  });
});
