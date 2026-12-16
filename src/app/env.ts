import { z } from "zod";
import { MIN_SECRET_LENGTH } from "../account/crypto.js";

/**
 * Environment for "GitHub App mode": the always-on backend that receives
 * webhooks, learns conventions and serves the settings API.
 *
 * App mode is opt-in. When GITHUB_APP_ID is not set, `loadAppEnv` returns null
 * and the server runs exactly as before (the read-only web demo). That keeps
 * the demo deployable on its own and makes App mode something you switch on,
 * not something every environment has to configure.
 */

const positiveInt = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) =>
      v === undefined || v.trim() === "" ? fallback : Number(v),
    )
    .pipe(z.number().int().positive());

const optionalText = z
  .string()
  .optional()
  .transform((v) =>
    v === undefined || v.trim() === "" ? undefined : v.trim(),
  );

const AppEnvSchema = z.object({
  GITHUB_APP_ID: z.string().regex(/^\d+$/, "must be the numeric App ID"),
  GITHUB_APP_PRIVATE_KEY: z.string().min(1, "is required"),
  GITHUB_WEBHOOK_SECRET: z.string().min(16, "must be at least 16 characters"),

  // Sign-in for the settings API. Optional as a group: without them the
  // webhook still reviews and learns, but nobody can change settings.
  GITHUB_CLIENT_ID: optionalText,
  GITHUB_CLIENT_SECRET: optionalText,
  SESSION_SECRET: optionalText.pipe(
    z.string().min(32, "must be at least 32 characters").optional(),
  ),
  OAUTH_REDIRECT_URI: optionalText,

  // Without MONGODB_URL the server keeps rules in memory (lost on restart).
  MONGODB_URL: optionalText,
  MONGODB_DB: z
    .string()
    .optional()
    .transform((v) => v?.trim() || "prism"),

  // Encrypts the API keys people save. Changing it makes every saved key
  // unreadable, so each account would have to enter theirs again.
  ENCRYPTION_KEY: optionalText.pipe(
    z.string().min(MIN_SECRET_LENGTH, `must be at least ${MIN_SECRET_LENGTH} characters`).optional(),
  ),

  // This server's own address, for the setup link in pull request comments.
  // Render sets RENDER_EXTERNAL_URL by itself.
  PUBLIC_URL: optionalText.pipe(z.string().url("must be a URL").optional()),
  RENDER_EXTERNAL_URL: optionalText,

  // Read-only token for public convention sources. Anonymous (60 req/h) without it.
  GITHUB_TOKEN: optionalText,

  MAX_CONCURRENT_APP_REVIEWS: positiveInt(2),
  MAX_TEAM_RULES: positiveInt(40),
  APP_REVIEW_TIMEOUT_SEC: positiveInt(600),
  APP_REVIEWS_PER_DAY: positiveInt(100),
});

export interface AppEnv {
  appId: string;
  privateKey: string;
  webhookSecret: string;
  oauth: {
    clientId: string;
    clientSecret: string;
    sessionSecret: string;
    redirectUri?: string;
  } | null;
  mongoUrl?: string;
  mongoDb: string;
  encryptionKey?: string;
  /** Origin only, no trailing slash. */
  publicUrl?: string;
  publicToken?: string;
  maxConcurrentReviews: number;
  maxTeamRules: number;
  reviewTimeoutMs: number;
  /** Per installation: its key pays, and strangers can open pull requests. */
  reviewsPerDay: number;
}

/**
 * GitHub hands you the private key as a .pem file. Hosting dashboards mangle
 * multi-line values, so accept the common encodings: real newlines, literal
 * "\n" sequences, surrounding quotes, and Windows line endings.
 */
export function normalizePrivateKey(raw: string): string {
  return raw
    .trim()
    .replace(/^(["'])([\s\S]*)\1$/, "$2")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n");
}

export function loadAppEnv(
  env: NodeJS.ProcessEnv = process.env,
): AppEnv | null {
  if (!env["GITHUB_APP_ID"]?.trim()) return null;

  const parsed = AppEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join(".")} ${i.message}`)
      .join("; ");
    throw new Error(`GitHub App mode is misconfigured: ${problems}`);
  }
  const e = parsed.data;

  const oauthParts = [
    e.GITHUB_CLIENT_ID,
    e.GITHUB_CLIENT_SECRET,
    e.SESSION_SECRET,
  ];
  const oauthSet = oauthParts.filter(Boolean).length;
  if (oauthSet > 0 && oauthSet < oauthParts.length) {
    throw new Error(
      "Sign-in needs all of GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and SESSION_SECRET, or none of them.",
    );
  }

  if (e.MONGODB_URL && !e.ENCRYPTION_KEY) {
    throw new Error(
      "ENCRYPTION_KEY is required with MONGODB_URL: it encrypts the API keys people save. " +
        "Generate one with `openssl rand -hex 32`.",
    );
  }
  const publicUrl = e.PUBLIC_URL ?? e.RENDER_EXTERNAL_URL ?? e.OAUTH_REDIRECT_URI;

  return {
    appId: e.GITHUB_APP_ID,
    privateKey: normalizePrivateKey(e.GITHUB_APP_PRIVATE_KEY),
    webhookSecret: e.GITHUB_WEBHOOK_SECRET,
    oauth:
      e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET && e.SESSION_SECRET
        ? {
            clientId: e.GITHUB_CLIENT_ID,
            clientSecret: e.GITHUB_CLIENT_SECRET,
            sessionSecret: e.SESSION_SECRET,
            ...(e.OAUTH_REDIRECT_URI
              ? { redirectUri: e.OAUTH_REDIRECT_URI }
              : {}),
          }
        : null,
    ...(e.MONGODB_URL ? { mongoUrl: e.MONGODB_URL } : {}),
    mongoDb: e.MONGODB_DB,
    ...(e.ENCRYPTION_KEY ? { encryptionKey: e.ENCRYPTION_KEY } : {}),
    ...(publicUrl ? { publicUrl: new URL(publicUrl).origin } : {}),
    ...(e.GITHUB_TOKEN ? { publicToken: e.GITHUB_TOKEN } : {}),
    maxConcurrentReviews: e.MAX_CONCURRENT_APP_REVIEWS,
    maxTeamRules: e.MAX_TEAM_RULES,
    reviewTimeoutMs: e.APP_REVIEW_TIMEOUT_SEC * 1000,
    reviewsPerDay: e.APP_REVIEWS_PER_DAY,
  };
}
