import { z } from "zod";
import type { GitHubClient } from "./client.js";

/** One attempt by GitHub to send this App a webhook. */
export interface WebhookDelivery {
  /** Text, not a number: see `parseDeliveries`. */
  id: string;
  /** Shared by the first attempt and every resend of it. */
  guid: string;
  deliveredAt: Date;
  /** This server answered 2xx. */
  ok: boolean;
  event: string;
  action: string | null;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 5;

const DeliveryList = z.array(
  z.object({
    id: z.string(),
    guid: z.string(),
    delivered_at: z.coerce.date(),
    status_code: z.number(),
    event: z.string(),
    action: z.string().nullable(),
  }),
);

/**
 * GitHub's delivery ids have 19 digits. JavaScript numbers hold about 16, so
 * JSON.parse rounds them, and the rounded id belongs to no delivery or to the
 * wrong one. They are quoted before parsing to keep every digit.
 */
export function parseDeliveries(json: string): WebhookDelivery[] {
  const exact = json.replace(/"id"\s*:\s*(\d+)/g, '"id":"$1"');
  return DeliveryList.parse(JSON.parse(exact)).map((d) => ({
    id: d.id,
    guid: d.guid,
    deliveredAt: d.delivered_at,
    ok: d.status_code >= 200 && d.status_code < 300,
    event: d.event,
    action: d.action,
  }));
}

function nextCursor(link: string | undefined): string | null {
  const next = link?.split(",").find((part) => part.includes('rel="next"'));
  const url = /<([^>]+)>/.exec(next ?? "")?.[1];
  return url ? new URL(url).searchParams.get("cursor") : null;
}

/** `app` must be authenticated as the App itself. */
export async function deliveriesSince(app: GitHubClient, since: Date): Promise<WebhookDelivery[]> {
  const all: WebhookDelivery[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await app.request("GET /app/hook/deliveries", {
      per_page: PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
      // Hand over the body unparsed, so the ids survive.
      request: { parseSuccessResponseBody: false },
    });
    const found = parseDeliveries(await new Response(res.data as unknown as ReadableStream).text());
    all.push(...found);
    cursor = nextCursor(res.headers.link);
    const oldest = found.at(-1);
    if (!cursor || !oldest || oldest.deliveredAt < since) break;
  }
  return all.filter((d) => d.deliveredAt >= since);
}

export async function redeliver(app: GitHubClient, id: string): Promise<void> {
  await app.request(`POST /app/hook/deliveries/${encodeURIComponent(id)}/attempts`);
}
