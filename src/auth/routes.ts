import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { OAuthClient } from "./oauth.js";
import { clearSession, COOKIE_OPTIONS, readSession, SESSION_TTL_MS, STATE_COOKIE, writeSession } from "./session.js";

export interface AuthRouteDeps {
  oauth: OAuthClient;
  sessionSecret: string;
  /** Where the browser lands after sign-in (the settings page). */
  afterLoginPath?: string;
  log: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

const STATE_TTL_SEC = 10 * 60;

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * GET  /api/auth/github/login     start sign-in (sets a one-time `state` cookie)
 * GET  /api/auth/github/callback  GitHub sends the user back here
 * GET  /api/auth/me               who is signed in, or 401
 * POST /api/auth/logout           clear the session
 *
 * `state` is the login-CSRF defence: a random value stored in a cookie and
 * sent to GitHub, which must come back unchanged. Without it, an attacker could
 * send you a callback URL carrying *their* code and sign you in as them.
 *
 * One path arrives without state: with "Request user authorization during
 * installation" enabled, GitHub redirects here straight after an install. Its
 * code is ignored and a normal sign-in is started instead, which GitHub answers
 * at once because the user has just authorized the App. Accepting that code
 * would let anyone forge such a link, sign you in to *their* account, and wait
 * for you to paste your API key into it.
 */
export function mountAuth(app: Hono, deps: AuthRouteDeps): void {
  const after = deps.afterLoginPath ?? "/setup";
  const now = deps.now ?? Date.now;
  const back = (params: Record<string, string> = {}) => {
    const q = new URLSearchParams(params).toString();
    return after + (q ? `?${q}` : "");
  };

  app.get("/api/auth/github/login", (c) => {
    const state = randomBytes(16).toString("hex");
    // Where to land afterwards travels in our own cookie, not through GitHub.
    const installationId = /^\d{1,15}$/.exec(c.req.query("installation_id") ?? "")?.[0] ?? "";
    setCookie(c, STATE_COOKIE, `${state}.${installationId}`, { ...COOKIE_OPTIONS, maxAge: STATE_TTL_SEC });
    return c.redirect(deps.oauth.authorizeUrl(state), 302);
  });

  app.get("/api/auth/github/callback", async (c) => {
    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const setupAction = c.req.query("setup_action");
    const [expected = "", wanted = ""] = (getCookie(c, STATE_COOKIE) ?? "").split(".");
    deleteCookie(c, STATE_COOKIE, COOKIE_OPTIONS);

    if (c.req.query("error")) return c.redirect(back({ auth_error: "Sign-in was cancelled." }), 302);
    if (!state && setupAction) {
      const id = new URLSearchParams({ installation_id: c.req.query("installation_id") ?? "" });
      return c.redirect(`/api/auth/github/login?${id.toString()}`, 302);
    }
    if (!code) return c.redirect(back({ auth_error: "GitHub did not return a sign-in code." }), 302);

    if (!state || !expected || !sameString(state, expected)) {
      return c.redirect(back({ auth_error: "Sign-in expired or was tampered with. Try again." }), 302);
    }

    try {
      const token = await deps.oauth.exchangeCode(code);
      const who = await deps.oauth.identify(token);
      await writeSession(c, deps.sessionSecret, { ...who, signedInAt: now(), exp: now() + SESSION_TTL_MS });
      deps.log({ msg: "auth.signed_in", login: who.login, installations: who.installationIds.length });

      const requested = Number(wanted || c.req.query("installation_id"));
      return c.redirect(
        back(who.installationIds.includes(requested) ? { installation_id: String(requested) } : {}),
        302,
      );
    } catch (err) {
      deps.log({ msg: "auth.failed", error: err instanceof Error ? err.message : String(err) });
      return c.redirect(back({ auth_error: "GitHub sign-in failed. Try again." }), 302);
    }
  });

  app.get("/api/auth/me", async (c) => {
    const session = await readSession(c, deps.sessionSecret, now());
    if (!session) return c.json({ error: { code: "unauthorized", message: "Not signed in." } }, 401);
    return c.json({ data: { login: session.login, installationIds: session.installationIds } });
  });

  app.post("/api/auth/logout", (c) => {
    clearSession(c);
    return c.body(null, 204);
  });
}
