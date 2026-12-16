import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { repoSetFingerprint } from "../src/account/access.js";
import { GitHubOAuth, type OAuthClient } from "../src/auth/oauth.js";
import { mountAuth } from "../src/auth/routes.js";
import { readSession, SESSION_COOKIE, STATE_COOKIE, writeSession } from "../src/auth/session.js";

const SECRET = "s".repeat(32);

function fakeOAuth(over: Partial<OAuthClient> = {}): OAuthClient {
  return {
    authorizeUrl: (state) => `https://github.com/login/oauth/authorize?state=${state}`,
    exchangeCode: vi.fn(async () => "user-token"),
    identify: vi.fn(async () => ({ userId: 1, login: "octocat", installationIds: [11, 12], repoIds: [5], adminOf: {} })),
    ...over,
  };
}

function setup(oauth = fakeOAuth()) {
  const app = new Hono();
  mountAuth(app, { oauth, sessionSecret: SECRET, log: () => {} });
  return { app, oauth };
}

/** "name=value" pairs from Set-Cookie headers, ready for a Cookie header. */
function cookiesOf(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .join("; ");
}

describe("sign-in flow", () => {
  it("login sets a state cookie and redirects to GitHub with the same state", async () => {
    const { app } = setup();
    const res = await app.request("/api/auth/github/login");
    expect(res.status).toBe(302);
    const state = /prism_oauth_state=([0-9a-f]+)/.exec(cookiesOf(res))?.[1];
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(res.headers.get("location")).toContain(`state=${state}`);
  });

  it("callback with matching state creates a session and lands on /setup", async () => {
    const { app } = setup();
    const res = await app.request("/api/auth/github/callback?code=c&state=abc&installation_id=12", {
      headers: { cookie: `${STATE_COOKIE}=abc` },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/setup?installation_id=12");
    const me = await app.request("/api/auth/me", { headers: { cookie: cookiesOf(res) } });
    expect(await me.json()).toEqual({ data: { login: "octocat", installationIds: [11, 12] } });
  });

  it("refuses a callback whose state does not match", async () => {
    const { app, oauth } = setup();
    const res = await app.request("/api/auth/github/callback?code=c&state=abc", {
      headers: { cookie: `${STATE_COOKIE}=other` },
    });
    expect(res.headers.get("location")).toContain("auth_error=");
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
  });

  it("never accepts the code of a link that has no state, even after an install", async () => {
    const { app, oauth } = setup();
    const res = await app.request("/api/auth/github/callback?code=c&installation_id=11&setup_action=install");
    // Anyone can write such a link with their own code in it. Start over instead.
    expect(res.headers.get("location")).toBe("/api/auth/github/login?installation_id=11");
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
    expect(cookiesOf(res)).not.toContain(`${SESSION_COOKIE}=`);

    const bare = await app.request("/api/auth/github/callback?code=c");
    expect(bare.headers.get("location")).toContain("auth_error=");
  });

  async function signIn(app: Hono, query: string) {
    const login = await app.request(`/api/auth/github/login${query}`);
    const state = new URL(login.headers.get("location")!).searchParams.get("state");
    return app.request(`/api/auth/github/callback?code=c&state=${state}`, { headers: { cookie: cookiesOf(login) } });
  }

  it("returns to the installation that sign-in started from, if the user can manage it", async () => {
    const { app } = setup();
    expect((await signIn(app, "?installation_id=11")).headers.get("location")).toBe("/setup?installation_id=11");
    expect((await signIn(app, "?installation_id=999")).headers.get("location")).toBe("/setup");
    expect((await signIn(app, "?installation_id=//evil")).headers.get("location")).toBe("/setup");
  });

  it("reports GitHub failures as a redirect, not a 500", async () => {
    const { app } = setup(fakeOAuth({ exchangeCode: async () => Promise.reject(new Error("bad_verification_code")) }));
    expect((await signIn(app, "")).headers.get("location")).toContain("auth_error=");
  });

  it("logout clears the session cookie", async () => {
    const { app } = setup();
    const res = await app.request("/api/auth/logout", { method: "POST" });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=;`);
  });
});

describe("session cookie", () => {
  async function roundTrip(exp: number, readSecret = SECRET) {
    const app = new Hono();
    app.get("/set", async (c) => {
      await writeSession(c, SECRET, { userId: 1, login: "a", installationIds: [1], repoIds: [1], exp });
      return c.text("ok");
    });
    app.get("/get", async (c) => c.json(await readSession(c, readSecret)));
    const set = await app.request("/set");
    return (await app.request("/get", { headers: { cookie: cookiesOf(set) } })).json();
  }

  it("round-trips a valid session", async () => {
    expect(await roundTrip(Date.now() + 60_000)).toMatchObject({ login: "a" });
  });

  it("rejects expired sessions and wrong secrets", async () => {
    expect(await roundTrip(Date.now() - 1)).toBeNull();
    expect(await roundTrip(Date.now() + 60_000, "t".repeat(32))).toBeNull();
  });

  it("rejects a session from before per-repository access was recorded", async () => {
    const app = new Hono();
    app.get("/set", async (c) => {
      const { setSignedCookie } = await import("hono/cookie");
      const old = JSON.stringify({ userId: 1, login: "a", installationIds: [1], exp: Date.now() + 60_000 });
      await setSignedCookie(c, SESSION_COOKIE, old, SECRET);
      return c.text("ok");
    });
    app.get("/get", async (c) => c.json(await readSession(c, SECRET)));
    const set = await app.request("/set");
    expect(await (await app.request("/get", { headers: { cookie: cookiesOf(set) } })).json()).toBeNull();
  });

  it("rejects a tampered cookie", async () => {
    const app = new Hono();
    app.get("/get", async (c) => c.json(await readSession(c, SECRET)));
    const forged = encodeURIComponent(JSON.stringify({ userId: 1, login: "x", installationIds: [1], repoIds: [1], exp: 9e15 })) + ".bogus";
    const res = await app.request("/get", { headers: { cookie: `${SESSION_COOKIE}=${forged}` } });
    expect(await res.json()).toBeNull();
  });
});

describe("GitHubOAuth", () => {
  it("builds the authorize URL, with redirect_uri only when configured", async () => {
    expect(new GitHubOAuth("Iv1.id", "secret").authorizeUrl("st")).toBe(
      "https://github.com/login/oauth/authorize?client_id=Iv1.id&state=st",
    );
    expect(new GitHubOAuth("Iv1.id", "secret", "https://x/cb").authorizeUrl("st")).toContain(
      "redirect_uri=https%3A%2F%2Fx%2Fcb",
    );
  });

  it("exchanges a code for a token, and surfaces GitHub's error otherwise", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ access_token: "ghu_x" }), { status: 200 }));
    expect(await new GitHubOAuth("id", "secret", undefined, ok as unknown as typeof fetch).exchangeCode("c")).toBe("ghu_x");
    const sent = JSON.parse(String((ok.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toEqual({ client_id: "id", client_secret: "secret", code: "c" });

    const bad = async () => new Response(JSON.stringify({ error: "bad_verification_code" }), { status: 200 });
    await expect(
      new GitHubOAuth("id", "secret", undefined, bad as unknown as typeof fetch).exchangeCode("c"),
    ).rejects.toThrow("bad_verification_code");
  });

  it("keeps only installations and repositories the user can push to", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    const repo = (id: number, permissions: Record<string, boolean>) => ({ id, full_name: `o/r${id}`, permissions });
    const api = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/user") return json({ id: 9, login: "alice" });
      if (url.pathname === "/user/installations") return json({ total_count: 2, installations: [{ id: 1 }, { id: 2 }] });
      if (url.pathname === "/user/installations/1/repositories") {
        return json({
          total_count: 3,
          repositories: [
            repo(10, { admin: false, maintain: false, push: false, pull: true }), // read-only
            repo(11, { admin: false, push: true, pull: true }),
            repo(12, { admin: true, push: true, pull: true }),
          ],
        });
      }
      if (url.pathname === "/user/installations/2/repositories") {
        return json({ total_count: 1, repositories: [repo(20, { push: false, pull: true })] });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", api);
    try {
      const who = await new GitHubOAuth("id", "secret").identify("ghu_x");
      // Installation 2 is visible, but the user cannot manage anything in it.
      expect(who).toEqual({ userId: 9, login: "alice", installationIds: [1], repoIds: [11, 12], adminOf: { "1": repoSetFingerprint([12]) } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
