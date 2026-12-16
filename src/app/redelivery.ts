import type { WebhookDelivery } from "../github/deliveries.js";

/**
 * Asks GitHub to resend webhooks this server missed.
 *
 * GitHub gives a webhook ten seconds and never retries by itself. A host that
 * sleeps when idle takes longer than that to wake, and so does a restart or a
 * database outage, so the first pull request after a quiet spell would get no
 * review at all. GitHub does keep a log of what failed, and the missed webhook
 * is what wakes the server, so checking that log after startup finds it.
 *
 * A resend never reviews twice: the webhook route ignores ids it has handled,
 * and a review job skips closed pull requests and commits already reviewed.
 */

/** Long enough for an outage, short enough not to review last week's pushes. */
export const LOOKBACK_MS = 6 * 60 * 60 * 1000;
/** Includes the original. Past this, the webhook itself is the problem. */
export const MAX_ATTEMPTS = 3;
/** Resends per check, so a long outage cannot flood the review queue. */
export const MAX_RESENDS = 20;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** The events that make this server do something; see webhook.ts. */
const HANDLED = new Set([
  "pull_request.opened",
  "pull_request.synchronize",
  "pull_request.reopened",
  "pull_request.ready_for_review",
  "pull_request.closed",
  "installation.created",
  "installation.deleted",
  "installation_repositories.added",
]);

/** Which deliveries to resend, oldest first. Pure, for testing. */
export function missedDeliveries(deliveries: WebhookDelivery[], now: number): WebhookDelivery[] {
  const byGuid = new Map<string, WebhookDelivery[]>();
  for (const d of deliveries) byGuid.set(d.guid, [...(byGuid.get(d.guid) ?? []), d]);

  return [...byGuid.values()]
    .filter((attempts) => attempts.length < MAX_ATTEMPTS && !attempts.some((a) => a.ok))
    .map((attempts) => attempts.reduce((a, b) => (a.deliveredAt >= b.deliveredAt ? a : b)))
    .filter((d) => HANDLED.has(`${d.event}.${d.action}`) && now - d.deliveredAt.getTime() < LOOKBACK_MS)
    .sort((a, b) => a.deliveredAt.getTime() - b.deliveredAt.getTime())
    .slice(0, MAX_RESENDS);
}

export interface DeliveryLog {
  /** Everything delivered since a moment, newest first. */
  deliveriesSince(since: Date): Promise<WebhookDelivery[]>;
  redeliver(id: string): Promise<void>;
}

export async function resendMissed(
  github: DeliveryLog,
  log: (entry: Record<string, unknown>) => void,
  now = Date.now(),
): Promise<number> {
  const missed = missedDeliveries(await github.deliveriesSince(new Date(now - LOOKBACK_MS)), now);
  let sent = 0;
  for (const d of missed) {
    try {
      await github.redeliver(d.id);
      sent += 1;
      log({ msg: "webhook.resend_requested", event: d.event, action: d.action, delivery: d.guid });
    } catch (err) {
      log({ msg: "webhook.resend_failed", delivery: d.guid, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return sent;
}

/** Check shortly after startup, then every few minutes. Returns a stop function. */
export function startResendingMissed(
  github: DeliveryLog,
  log: (entry: Record<string, unknown>) => void,
  intervalMs = CHECK_INTERVAL_MS,
  firstDelayMs = 5_000,
): () => void {
  let running = false;
  const check = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await resendMissed(github, log);
    } catch (err) {
      log({ msg: "webhook.resend_check_failed", error: err instanceof Error ? err.message : String(err) });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void check(), firstDelayMs);
  const interval = setInterval(() => void check(), intervalMs);
  first.unref();
  interval.unref();
  return () => {
    clearTimeout(first);
    clearInterval(interval);
  };
}
