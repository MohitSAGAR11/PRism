import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { GitHubOAuth, type OAuthClient } from "../src/auth/oauth.js";
import { mountAuth } from "../src/auth/routes.js";
import { readSession, SESSION_COOKIE, STATE_COOKIE, writeSession } from "../src/auth/session.js";

const SECRET = "s".repeat(32);

function fakeOAuth(over: Partial<OAuthClient> = {}): OAuthClient {
  return {
    authorizeUrl: (state) => `https://github.com/login/oauth/authorize?state=${state}`,
    exchangeCode: vi.fn(async () => "user-token"),
    identify: vi.fn(async () => ({ userId: 1, login: "octocat", installationIds: [11, 12] })),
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

  it("allows the stateless install-time redirect only with setup_action", async () => {
    const { app } = setup();
    const ok = await app.request("/api/auth/github/callback?code=c&installation_id=11&setup_action=install");
    expect(ok.headers.get("location")).toBe("/setup?installation_id=11");
    const bad = await app.request("/api/auth/github/callback?code=c");
    expect(bad.headers.get("location")).toContain("auth_error=");
  });

  it("does not echo an installation the user cannot access", async () => {
    const { app } = setup();
    const res = await app.request("/api/auth/github/callback?code=c&installation_id=999&setup_action=install");
    expect(res.headers.get("location")).toBe("/setup");
  });

  it("reports GitHub failures as a redirect, not a 500", async () => {
    const { app } = setup(fakeOAuth({ exchangeCode: async () => Promise.reject(new Error("bad_verification_code")) }));
    const res = await app.request("/api/auth/github/callback?code=c&setup_action=install");
    expect(res.headers.get("location")).toContain("auth_error=");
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
      await writeSession(c, SECRET, { userId: 1, login: "a", installationIds: [1], exp });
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

  it("rejects a tampered cookie", async () => {
    const app = new Hono();
    app.get("/get", async (c) => c.json(await readSession(c, SECRET)));
    const forged = encodeURIComponent(JSON.stringify({ userId: 1, login: "x", installationIds: [1], exp: 9e15 })) + ".bogus";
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
});
