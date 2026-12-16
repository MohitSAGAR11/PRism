import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";

/**
 * Stateless sessions: the cookie itself holds who you are and which App
 * installations you may manage, signed with HMAC-SHA256 (SESSION_SECRET) by
 * Hono's signed-cookie helpers. Nothing is stored server-side, so any instance
 * can read any session and a restart logs nobody out.
 *
 * The trade-off: installation access is captured at sign-in. If someone loses
 * access on GitHub, their session keeps it until it expires (7 days) or they
 * sign in again. Keep the TTL short for that reason.
 */

export const SESSION_COOKIE = "prism_session";
export const STATE_COOKIE = "prism_oauth_state";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SessionSchema = z.object({
  userId: z.number().int(),
  login: z.string(),
  installationIds: z.array(z.number().int()),
  /** Repositories (GitHub ids) the user can push to, across those installations. */
  repoIds: z.array(z.number().int()),
  /** See account/access.ts: who may change an installation's API key. */
  adminOf: z.record(z.string()).default({}),
  signedInAt: z.number().default(0),
  exp: z.number(),
});

export type Session = z.infer<typeof SessionSchema>;
/** What `writeSession` accepts: fields with a default may be left out. */
export type SessionInput = z.input<typeof SessionSchema>;

/** Hono context type for routes behind `requireSession`. */
export type AuthEnv = { Variables: { session: Session } };

export const COOKIE_OPTIONS = {
  httpOnly: true, // JavaScript on the page cannot read it, so XSS cannot steal it.
  secure: true, // Only sent over HTTPS (browsers also allow it on http://localhost).
  sameSite: "Lax", // Not sent on cross-site POST/PUT/DELETE: the main CSRF defence.
  path: "/",
} as const;

export async function readSession(c: Context, secret: string, now = Date.now()): Promise<Session | null> {
  const raw = await getSignedCookie(c, secret, SESSION_COOKIE);
  if (!raw) return null; // missing (undefined) or bad signature (false)
  try {
    const parsed = SessionSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.exp < now) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export async function writeSession(c: Context, secret: string, session: SessionInput): Promise<void> {
  await setSignedCookie(c, SESSION_COOKIE, JSON.stringify(session), secret, {
    ...COOKIE_OPTIONS,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSession(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, COOKIE_OPTIONS);
}

/** 401 unless the request carries a valid session; puts it on `c.var.session`. */
export function requireSession(secret: string): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const session = await readSession(c, secret);
    if (!session) {
      return c.json({ error: { code: "unauthorized", message: "Sign in with GitHub first." } }, 401);
    }
    c.set("session", session);
    await next();
  };
}
