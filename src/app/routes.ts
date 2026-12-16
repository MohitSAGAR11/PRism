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
        // The key first: it is what someone uninstalling most wants gone.
        await deps.accounts.delete(task.installationId);
        return deps.store.deleteInstallation(task.installationId);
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
      if (delivery) seen.set(delivery, true);
      if (task.kind === "ignore") return c.json({ ignored: task.reason }, 200);

      deps.log({ msg: "webhook.accepted", event, kind: task.kind, delivery });
      void deps.dispatch(task).catch((err: unknown) =>
        deps.log({ msg: "webhook.task_failed", kind: task.kind, delivery, error: err instanceof Error ? err.message : String(err) }),
      );
      return c.json({ accepted: task.kind }, 202);
    },
  );
}
