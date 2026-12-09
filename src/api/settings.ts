import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireSession, type AuthEnv } from "../auth/session.js";
import { CATEGORIES, SEVERITIES } from "../config.js";
import { ruleKey } from "../conventions/rules.js";
import { installationScope, parseRepoName } from "../conventions/scopes.js";
import { effectiveRules, loadRuleView } from "../conventions/team-rules.js";
import type { LearningTriggers } from "../conventions/triggers.js";
import type { ConventionSource, ConventionStore } from "../conventions/types.js";
import { publicRepoName, type GitHubAppApi, type InstalledRepo } from "../github/app-auth.js";
import type { GitHubClient } from "../github/client.js";
import { SlidingWindowLimiter } from "../server/limits.js";

/**
 * The settings API, mounted at /api/settings. Every route:
 *   1. needs a signed-in session                          (401 otherwise)
 *   2. checks the installation id is in that session      (403 otherwise)
 *   3. resolves the repository against the installation's
 *      own repository list, which also fixes its casing   (404 otherwise)
 *
 * Responses: `{ data: ... }` on success, `{ error: { code, message } }` on
 * failure, the same error shape the demo API uses.
 */

export interface SettingsDeps {
  github: GitHubAppApi;
  store: ConventionStore;
  triggers: LearningTriggers;
  publicReader: GitHubClient;
  sessionSecret: string;
  log: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

type ApiCode = "invalid_request" | "forbidden" | "not_found" | "conflict" | "rate_limited" | "unsupported_media" | "internal";

function fail(c: Context, status: 400 | 403 | 404 | 409 | 415 | 429 | 500, code: ApiCode, message: string, extra: Record<string, unknown> = {}) {
  return c.json({ error: { code, message, ...extra } }, status);
}

// ---- request bodies -------------------------------------------------------

const RuleInputSchema = z
  .object({
    rule: z.string().trim().min(1).max(500),
    rationale: z.string().trim().min(1).max(1_000),
    category: z.enum(CATEGORIES),
    severity: z.enum(SEVERITIES),
  })
  .strict();

const RulePatchSchema = RuleInputSchema.partial()
  .extend({ enabled: z.boolean().optional() })
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined), "nothing to update");

const SourcesSchema = z
  .object({
    sources: z.array(z.string()).max(10),
    allowPublic: z.boolean().default(false),
  })
  .strict();

const LearnedToggleSchema = z.object({ rule: z.string().min(1).max(500), enabled: z.boolean() }).strict();

async function parseJson<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<{ ok: true; value: z.infer<T> } | { ok: false; message: string }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, message: "Body must be JSON." };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") };
  }
  return { ok: true, value: parsed.data };
}

// ---- the router -----------------------------------------------------------

const REPO_CACHE_MS = 60_000;

export function settingsRoutes(deps: SettingsDeps): Hono<AuthEnv> {
  const api = new Hono<AuthEnv>();
  const now = deps.now ?? Date.now;
  const limiter = new SlidingWindowLimiter(120, 60_000, now);
  const learnLimiter = new SlidingWindowLimiter(5, 60 * 60_000, now);
  // Listing an installation's repositories costs a GitHub call; most requests
  // in a session hit the same installation, so cache it briefly.
  const repoCache = new Map<number, { at: number; repos: InstalledRepo[] }>();

  const reposOf = async (installationId: number): Promise<InstalledRepo[]> => {
    const hit = repoCache.get(installationId);
    if (hit && now() - hit.at < REPO_CACHE_MS) return hit.repos;
    const repos = await deps.github.installationRepos(installationId);
    repoCache.set(installationId, { at: now(), repos });
    return repos;
  };

  // A state-changing request must be JSON. A cross-site page cannot send a
  // JSON request without a CORS preflight, and this server answers no
  // preflights, so together with SameSite=Lax cookies this blocks CSRF.
  api.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const type = c.req.header("content-type") ?? "";
      if (!type.toLowerCase().startsWith("application/json")) {
        return fail(c, 415, "unsupported_media", "Send Content-Type: application/json.");
      }
    }
    await next();
  });

  api.use("*", requireSession(deps.sessionSecret));

  api.use("*", async (c, next) => {
    const gate = limiter.take(c.var.session.login);
    if (!gate.ok) return fail(c, 429, "rate_limited", "Too many requests. Slow down a little.");
    await next();
  });

  /** Installation id from the path, checked against the session. */
  const installationOf = (c: Context<AuthEnv>): number | null => {
    const id = Number(c.req.param("installationId"));
    if (!Number.isInteger(id) || id <= 0) return null;
    return c.var.session.installationIds.includes(id) ? id : null;
  };

  /**
   * The installation's repositories this user may manage: the ones they could
   * push to at sign-in. Being able to see an installation is not enough, since
   * an org-wide installation is visible to anyone who can read one of its repos.
   */
  const manageableRepos = async (c: Context<AuthEnv>, installationId: number): Promise<InstalledRepo[]> => {
    const allowed = new Set(c.var.session.repoIds);
    return (await reposOf(installationId)).filter((r) => allowed.has(r.id));
  };

  /** The installed repository named in the path, if the installation covers it. */
  const repoOf = async (c: Context<AuthEnv>, installationId: number): Promise<InstalledRepo | null> => {
    const name = parseRepoName(`${c.req.param("owner")}/${c.req.param("repo")}`);
    if (!name) return null;
    return (await reposOf(installationId)).find((r) => r.fullName.toLowerCase() === name.toLowerCase()) ?? null;
  };

  /** Common guard for /installations/:installationId/repos/:owner/:repo/... routes. */
  const target = async (c: Context<AuthEnv>): Promise<{ installationId: number; repository: string } | Response> => {
    const installationId = installationOf(c);
    if (installationId === null) return fail(c, 403, "forbidden", "You cannot manage this installation.");
    const repo = await repoOf(c, installationId);
    if (!repo) return fail(c, 404, "not_found", "The App is not installed on that repository.");
    if (!c.var.session.repoIds.includes(repo.id)) {
      return fail(c, 403, "forbidden", "You need write access to this repository to manage it.");
    }
    return { installationId, repository: repo.fullName };
  };

  // GET /installations -> the installations this user can manage, with account names.
  api.get("/installations", async (c) => {
    const infos = await Promise.all(
      c.var.session.installationIds.map((id) => deps.github.describeInstallation(id).catch(() => null)),
    );
    return c.json({ data: infos.filter((i) => i !== null) });
  });

  // GET /installations/:installationId/repos -> repositories in one installation.
  api.get("/installations/:installationId/repos", async (c) => {
    const installationId = installationOf(c);
    if (installationId === null) return fail(c, 403, "forbidden", "You cannot manage this installation.");
    return c.json({ data: await manageableRepos(c, installationId) });
  });

  // GET .../repos/:owner/:repo -> sources, every rule (with enabled flags), learning status.
  api.get("/installations/:installationId/repos/:owner/:repo", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const [settings, view, learned] = await Promise.all([
      deps.store.getSettings(t.installationId, t.repository),
      loadRuleView(deps.store, t.installationId, t.repository),
      deps.store.getLearned(installationScope(t.installationId, t.repository)),
    ]);
    return c.json({
      data: {
        repository: t.repository,
        sources: settings?.sources ?? [],
        rules: view,
        effectiveCount: effectiveRules(view).length,
        learning: { learnedAt: learned.learnedAt, attemptedAt: learned.attemptedAt, sampledPulls: learned.sampledPulls },
      },
    });
  });

  // PUT .../sources  { sources: ["org/standards", "redis/redis"], allowPublic: true }
  api.put("/installations/:installationId/repos/:owner/:repo/sources", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const body = await parseJson(c, SourcesSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);

    // Only repositories this user manages count as installation sources, so a
    // private repository they cannot write to never leaks its learned rules.
    // Anything else must qualify as a public source.
    const installed = new Map(
      (await manageableRepos(c, t.installationId)).map((r) => [r.fullName.toLowerCase(), r.fullName]),
    );
    const sources: ConventionSource[] = [];
    const missing: string[] = [];
    const seen = new Set<string>([t.repository.toLowerCase()]); // a repo is never its own source

    for (const rawName of body.value.sources) {
      const name = parseRepoName(rawName);
      if (!name) {
        missing.push(rawName);
        continue;
      }
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());

      const installedName = installed.get(name.toLowerCase());
      if (installedName) {
        sources.push({ repository: installedName, visibility: "installation" });
        continue;
      }
      // Not installed: allowed only if the user opted in and it really is public.
      const publicName = body.value.allowPublic ? await publicRepoName(deps.publicReader, name) : null;
      if (publicName) sources.push({ repository: publicName, visibility: "public" });
      else missing.push(name);
    }

    if (missing.length > 0) {
      return fail(
        c,
        409,
        "conflict",
        body.value.allowPublic
          ? "Some sources are neither in this installation nor public."
          : "Some sources are not in this installation. Install the App there, or allow public sources.",
        { missing },
      );
    }

    const saved = await deps.store.saveSources(t.installationId, t.repository, sources);
    void deps.triggers.onSettingsSaved(t.installationId, t.repository, sources);
    return c.json({ data: saved });
  });

  // POST .../rules  -> add a custom rule
  api.post("/installations/:installationId/repos/:owner/:repo/rules", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const body = await parseJson(c, RuleInputSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);
    try {
      const rule = await deps.store.addCustom(installationScope(t.installationId, t.repository), body.value);
      return c.json({ data: rule }, 201);
    } catch (err) {
      return fail(c, 409, "conflict", err instanceof Error ? err.message : "Could not add the rule.");
    }
  });

  // PATCH .../rules/:ruleId  -> edit or enable/disable a custom rule
  api.patch("/installations/:installationId/repos/:owner/:repo/rules/:ruleId", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const body = await parseJson(c, RulePatchSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);
    const updated = await deps.store.updateCustom(
      installationScope(t.installationId, t.repository),
      c.req.param("ruleId"),
      body.value,
    );
    return updated ? c.json({ data: updated }) : fail(c, 404, "not_found", "No custom rule with that id.");
  });

  // DELETE .../rules/:ruleId
  api.delete("/installations/:installationId/repos/:owner/:repo/rules/:ruleId", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const deleted = await deps.store.deleteCustom(installationScope(t.installationId, t.repository), c.req.param("ruleId"));
    return deleted ? c.body(null, 204) : fail(c, 404, "not_found", "No custom rule with that id.");
  });

  // PUT .../learned-rules  { rule: "<text>", enabled: false } -> switch a learned rule off for this repo only
  api.put("/installations/:installationId/repos/:owner/:repo/learned-rules", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    const body = await parseJson(c, LearnedToggleSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);

    const key = ruleKey({ rule: body.value.rule });
    const view = await loadRuleView(deps.store, t.installationId, t.repository);
    const learned = [...view.own, ...view.sources.flatMap((s) => s.rules)];
    if (!learned.some((r) => ruleKey(r) === key)) {
      return fail(c, 404, "not_found", "No learned rule with that text applies to this repository.");
    }
    try {
      await deps.store.setRuleDisabled(t.installationId, t.repository, key, !body.value.enabled);
    } catch (err) {
      return fail(c, 409, "conflict", err instanceof Error ? err.message : "Could not update the rule.");
    }
    return c.json({ data: { rule: body.value.rule, enabled: body.value.enabled } });
  });

  // POST .../learn  -> relearn the repository now (5 per hour per user)
  api.post("/installations/:installationId/repos/:owner/:repo/learn", async (c) => {
    const t = await target(c);
    if (t instanceof Response) return t;
    if (!learnLimiter.take(c.var.session.login).ok) {
      return fail(c, 429, "rate_limited", "Relearning is limited to 5 runs an hour.");
    }
    try {
      const outcome = await deps.triggers.learnNow(t.installationId, t.repository);
      return c.json({ data: outcome });
    } catch (err) {
      return fail(c, 500, "internal", err instanceof Error ? err.message : "Learning failed.");
    }
  });

  api.onError((err, c) => {
    deps.log({ msg: "settings.error", path: c.req.path, error: err.message });
    return fail(c, 500, "internal", "Something went wrong.");
  });

  return api;
}
