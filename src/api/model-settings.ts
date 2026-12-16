import type { Context, Hono } from "hono";
import { z } from "zod";
import { mayManageKey } from "../account/access.js";
import type { AccountService } from "../account/service.js";
import type { AuthEnv } from "../auth/session.js";
import type { LearningTriggers } from "../conventions/triggers.js";
import type { InstalledRepo } from "../github/app-auth.js";
import type { CheckResult } from "../llm/check.js";
import { describeModelError } from "../llm/errors.js";
import type { ModelInfo } from "../llm/models.js";
import { normalizeBaseUrl, type ModelProvider } from "../llm/provider.js";
import { SlidingWindowLimiter } from "../server/limits.js";
import { fail, parseJson } from "./http.js";

/**
 * An installation's API key and models:
 *
 *   GET    /installations/:id/model       what is set (never the key itself)
 *   POST   /installations/:id/model/list  the models a key can use
 *   PUT    /installations/:id/model       test, then save
 *   DELETE /installations/:id/model       forget the key; reviews stop
 *
 * Anyone who can manage a repository in the installation may look. Changing
 * anything takes admin access to all of them (see account/access.ts).
 */

export interface ModelRouteDeps {
  accounts: AccountService;
  triggers: LearningTriggers;
  listModels: (provider: ModelProvider) => Promise<ModelInfo[]>;
  checkModels: (provider: ModelProvider, models: string[]) => Promise<CheckResult>;
  reviewsPerDay: number;
  /** From settingsRoutes: the id in the path, if it is in the session. */
  installationOf: (c: Context<AuthEnv>) => number | null;
  /** Current repositories of an installation, not from a cache. */
  currentRepos: (installationId: number) => Promise<InstalledRepo[]>;
  log: (entry: Record<string, unknown>) => void;
  now: () => number;
}

const modelId = z.string().trim().min(1, "choose a model").max(200);
// Printable ASCII only: the key goes into an HTTP header.
const apiKey = z.string().trim().min(1).max(500).regex(/^[\x21-\x7e]+$/, "contains characters a key cannot have");

const ListSchema = z.object({ baseUrl: z.string(), apiKey: apiKey.optional() }).strict();
const SaveSchema = ListSchema.extend({
  model: modelId,
  verifyModel: modelId,
  contextLength: z.number().int().min(4_000).max(10_000_000).optional(),
}).strict();

/** Each of these makes this server call an address the user chose. */
const PROVIDER_CALLS_PER_HOUR = 40;
const HOUR_MS = 60 * 60 * 1000;

const NOT_ADMIN =
  "Only someone who administers every repository PRism is installed on can change the API key. " +
  "If that is you, sign in again to confirm it.";

export function registerModelRoutes(api: Hono<AuthEnv>, deps: ModelRouteDeps): void {
  const calls = new SlidingWindowLimiter(PROVIDER_CALLS_PER_HOUR, HOUR_MS, deps.now);

  const canEdit = async (c: Context<AuthEnv>, installationId: number): Promise<boolean> => {
    const repos = await deps.currentRepos(installationId);
    return mayManageKey(c.var.session, installationId, repos.map((r) => r.id), deps.now());
  };

  /** Guard for every route that changes settings or calls a provider. */
  const editable = async (c: Context<AuthEnv>): Promise<number | Response> => {
    const installationId = deps.installationOf(c);
    if (installationId === null) return fail(c, 403, "forbidden", "You cannot manage this installation.");
    if (!(await canEdit(c, installationId))) return fail(c, 403, "forbidden", NOT_ADMIN);
    return installationId;
  };

  const providerFrom = async (
    c: Context<AuthEnv>,
    installationId: number,
    body: { baseUrl: string; apiKey?: string; contextLength?: number },
  ): Promise<ModelProvider | Response> => {
    const url = normalizeBaseUrl(body.baseUrl);
    if (!url.ok) return fail(c, 400, "invalid_request", url.message);
    const key = body.apiKey ?? (await deps.accounts.savedKeyFor(installationId, url.value));
    if (!key) return fail(c, 400, "invalid_request", "Enter the API key for this address.");
    if (!calls.take(c.var.session.login).ok) {
      return fail(c, 429, "rate_limited", "Too many attempts. Try again in an hour.");
    }
    return deps.accounts.provider({ baseUrl: url.value, apiKey: key, contextLength: body.contextLength });
  };

  const view = async (installationId: number, editableByUser: boolean) => {
    const record = await deps.accounts.describe(installationId);
    const usable = record !== null && (await deps.accounts.models(installationId)) !== null;
    return {
      configured: usable,
      canEdit: editableByUser,
      reviewsPerDay: deps.reviewsPerDay,
      settings: record
        ? {
            baseUrl: record.baseUrl,
            keyHint: editableByUser ? record.keyHint : "",
            model: record.model,
            verifyModel: record.verifyModel,
            contextLength: record.contextLength ?? null,
            updatedBy: record.updatedBy,
            updatedAt: record.updatedAt,
          }
        : null,
    };
  };

  api.get("/installations/:installationId/model", async (c) => {
    const installationId = deps.installationOf(c);
    if (installationId === null) return fail(c, 403, "forbidden", "You cannot manage this installation.");
    return c.json({ data: await view(installationId, await canEdit(c, installationId)) });
  });

  api.post("/installations/:installationId/model/list", async (c) => {
    const installationId = await editable(c);
    if (installationId instanceof Response) return installationId;
    const body = await parseJson(c, ListSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);
    const provider = await providerFrom(c, installationId, body.value);
    if (provider instanceof Response) return provider;
    try {
      const models = await deps.listModels(provider);
      const sorted = models
        .map((m) => ({ id: m.id, contextLength: m.contextLength }))
        .sort((a, b) => a.id.localeCompare(b.id));
      return c.json({ data: sorted });
    } catch (err) {
      const reason = describeModelError(err instanceof Error ? err.message : String(err));
      return fail(c, 422, "model_error", `Could not list the models: ${reason}`);
    }
  });

  api.put("/installations/:installationId/model", async (c) => {
    const installationId = await editable(c);
    if (installationId instanceof Response) return installationId;
    const body = await parseJson(c, SaveSchema);
    if (!body.ok) return fail(c, 400, "invalid_request", body.message);
    const provider = await providerFrom(c, installationId, body.value);
    if (provider instanceof Response) return provider;

    const { model, verifyModel, contextLength } = body.value;
    const check = await deps.checkModels(provider, [model, verifyModel]);
    if (!check.ok) return fail(c, 422, "model_error", `${check.model} did not work: ${check.reason}`);

    const first = (await deps.accounts.models(installationId)) === null;
    await deps.accounts.save(
      installationId,
      { baseUrl: provider.baseUrl, apiKey: provider.apiKey, model, verifyModel, contextLength },
      c.var.session.login,
    );
    deps.log({ msg: "model.saved", installationId, by: c.var.session.login, host: new URL(provider.baseUrl).host });

    if (first) {
      // Learning was skipped at install time for want of a key; catch up now.
      const repos = await deps.currentRepos(installationId);
      void deps.triggers
        .onInstalled(installationId, repos.map((r) => r.fullName))
        .catch((err: unknown) => deps.log({ msg: "learn.failed", installationId, error: String(err) }));
    }
    return c.json({ data: await view(installationId, true) });
  });

  api.delete("/installations/:installationId/model", async (c) => {
    const installationId = await editable(c);
    if (installationId instanceof Response) return installationId;
    await deps.accounts.delete(installationId);
    deps.log({ msg: "model.deleted", installationId, by: c.var.session.login });
    return c.body(null, 204);
  });
}
