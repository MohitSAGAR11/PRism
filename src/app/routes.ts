import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AccountService } from "../account/service.js";
import type { LearningTriggers } from "../conventions/triggers.js";
import type { ConventionStore } from "../conventions/types.js";
import { LruCache } from "../server/limits.js";
import type { ReviewQueue } from "./review-queue.js";
import { classifyEvent, verifySignature, type WebhookTask } from "./webhook.js";

/** GitHub caps webhook payloads at 25 MB; PR events are far smaller. */
const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;

export interface DispatchDeps {
  queue: ReviewQueue;
  review: (task: Extract<WebhookTask, { kind: "review" }>, signal: AbortSignal) => Promise<void>;
  triggers: LearningTriggers;
  store: ConventionStore;
  accounts: Pick<AccountService, "delete">;
}

/** Delete everything stored for an installation. One failing must not spare the other. */
async function forget(deps: Pick<DispatchDeps, "accounts" | "store">, installationId: number): Promise<void> {
  const results = await Promise.allSettled([
    deps.accounts.delete(installationId),
    deps.store.deleteInstallation(installationId),
  ]);
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** Route a classified delivery to the code that handles it. */
export function createDispatcher(deps: DispatchDeps): (task: WebhookTask) => Promise<void> {
  return async (task) => {
    switch (task.kind) {
      case "review":
        // Lowercased: GitHub names are case-insensitive, the queue key is not.
        return deps.queue.enqueue(`${task.repository}#${task.pull}`.toLowerCase(), (signal) =>
          deps.review(task, signal),
        );
      case "learn-merged":
        return deps.triggers.onMerged(task.installationId, task.repository);
      case "learn-installed":
        return deps.triggers.onInstalled(task.installationId, task.repositories);
      case "uninstalled":
        return forget(deps, task.installationId);
      case "ignore":
        return;
    }
  };
}

export interface WebhookRouteDeps {
  secret: string;
  dispatch: (task: WebhookTask) => Promise<void>;
  log: (entry: Record<string, unknown>) => void;
}

/**
 * POST /api/github/webhook
 *
 * Answers within milliseconds and does the work afterwards: GitHub gives a
 * delivery 10 seconds before marking it failed, and a review takes a minute.
 *
 *   401  bad or missing signature (never parsed)
 *   400  signed but not JSON
 *   200  duplicate delivery, or an event this server ignores
 *   202  accepted; work runs in the background
 *   500  an uninstall whose data could not be deleted
 *
 * Uninstalls are the exception to "afterwards": deleting is quick, and only a
 * failed answer makes GitHub's log, and so redelivery.ts, try it again.
 */
export function mountWebhook(app: Hono, deps: WebhookRouteDeps): void {
  // GitHub retries and "Redeliver" re-send the same X-GitHub-Delivery id.
  const seen = new LruCache<true>(5_000);

  app.post(
    "/api/github/webhook",
    bodyLimit({ maxSize: MAX_WEBHOOK_BYTES, onError: (c) => c.json({ error: "payload too large" }, 413) }),
    async (c) => {
      const raw = new Uint8Array(await c.req.arrayBuffer());
      if (!verifySignature(deps.secret, raw, c.req.header("x-hub-signature-256"))) {
        return c.json({ error: "invalid signature" }, 401);
      }

      const delivery = c.req.header("x-github-delivery") ?? "";
      if (delivery && seen.has(delivery)) return c.json({ duplicate: true }, 200);

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return c.json({ error: "body is not JSON" }, 400);
      }

      const event = c.req.header("x-github-event") ?? "";
      const task = classifyEvent(event, payload);
      const logFailure = (err: unknown): void =>
        deps.log({ msg: "webhook.task_failed", kind: task.kind, delivery, error: err instanceof Error ? err.message : String(err) });

      if (task.kind === "uninstalled") {
        try {
          await deps.dispatch(task);
        } catch (err) {
          logFailure(err);
          return c.json({ error: "could not delete the stored data" }, 500);
        }
      }
      if (delivery) seen.set(delivery, true);
      if (task.kind === "ignore") return c.json({ ignored: task.reason }, 200);

      deps.log({ msg: "webhook.accepted", event, kind: task.kind, delivery });
      if (task.kind !== "uninstalled") void deps.dispatch(task).catch(logFailure);
      return c.json({ accepted: task.kind }, 202);
    },
  );
}
