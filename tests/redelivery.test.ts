import { describe, expect, it, vi } from "vitest";
import { LOOKBACK_MS, MAX_ATTEMPTS, MAX_RESENDS, missedDeliveries, resendMissed } from "../src/app/redelivery.js";
import { createOctokit } from "../src/github/client.js";
import { deliveriesSince, parseDeliveries, redeliver, type WebhookDelivery } from "../src/github/deliveries.js";

const NOW = Date.parse("2026-12-16T18:00:00Z");
const MINUTE = 60_000;

function delivery(over: Partial<WebhookDelivery> & { ago?: number } = {}): WebhookDelivery {
  const { ago = 2 * MINUTE, ...rest } = over;
  return { id: "1", guid: "g1", deliveredAt: new Date(NOW - ago), ok: false, event: "pull_request", action: "opened", ...rest };
}

describe("missedDeliveries", () => {
  it("picks a pull request GitHub could not deliver", () => {
    expect(missedDeliveries([delivery()], NOW)).toHaveLength(1);
  });

  it("leaves alone what got through, first time or on a resend", () => {
    expect(missedDeliveries([delivery({ ok: true })], NOW)).toEqual([]);
    expect(missedDeliveries([delivery({ id: "2", ok: true, ago: MINUTE }), delivery()], NOW)).toEqual([]);
  });

  it("ignores events this server does nothing with, and old ones", () => {
    expect(missedDeliveries([delivery({ event: "pull_request_review_comment", action: "created" })], NOW)).toEqual([]);
    expect(missedDeliveries([delivery({ action: "labeled" })], NOW)).toEqual([]);
    expect(missedDeliveries([delivery({ ago: LOOKBACK_MS + MINUTE })], NOW)).toEqual([]);
  });

  it("catches a missed uninstall, so the saved key is still deleted", () => {
    expect(missedDeliveries([delivery({ event: "installation", action: "deleted" })], NOW)).toHaveLength(1);
  });

  it("gives up on a webhook that keeps failing", () => {
    const attempts = Array.from({ length: MAX_ATTEMPTS }, (_, i) => delivery({ id: String(i), ago: (i + 1) * MINUTE }));
    expect(missedDeliveries(attempts, NOW)).toEqual([]);
    expect(missedDeliveries(attempts.slice(1), NOW)).toHaveLength(1);
  });

  it("sends the oldest first, up to a limit", () => {
    const many = Array.from({ length: MAX_RESENDS + 5 }, (_, i) => delivery({ id: String(i), guid: `g${i}`, ago: (i + 1) * MINUTE }));
    const picked = missedDeliveries(many, NOW);
    expect(picked).toHaveLength(MAX_RESENDS);
    expect(picked[0]?.id).toBe(String(MAX_RESENDS + 4));
  });
});

describe("resendMissed", () => {
  it("carries on when GitHub refuses one", async () => {
    const github = {
      deliveriesSince: async () => [delivery({ id: "a", guid: "a", ago: 3 * MINUTE }), delivery({ id: "b", guid: "b" })],
      redeliver: vi.fn(async (id: string) => {
        if (id === "a") throw new Error("422");
      }),
    };
    expect(await resendMissed(github, () => {}, NOW)).toBe(1);
    expect(github.redeliver.mock.calls).toEqual([["a"], ["b"]]);
  });
});

// The real shape, with an id from GitHub's log: too long for a JavaScript number.
const row = (id: string, at: string) =>
  `{"id":${id},"guid":"g-${id}","delivered_at":"${at}","redelivery":false,"duration":0.4,"status":"OK","status_code":502,"event":"pull_request","action":"opened","installation_id":1,"repository_id":2}`;
const LONG_ID = "3859980229034377217";

describe("GitHub's delivery log", () => {
  it("keeps every digit of the id", () => {
    expect(String(Number(LONG_ID))).not.toBe(LONG_ID);
    expect(parseDeliveries(`[${row(LONG_ID, "2026-12-16T17:59:00Z")}]`)[0]).toMatchObject({ id: LONG_ID, ok: false });
  });

  it("reads page after page until the log is older than asked, and resends the exact id", async () => {
    const asked: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      const u = new URL(String(url));
      asked.push(u.pathname + u.search);
      if (u.pathname.endsWith("/attempts")) return new Response("{}", { status: 202, headers: { "content-type": "application/json" } });
      const second = u.searchParams.has("cursor");
      return new Response(`[${second ? row("12", "2026-12-16T10:00:00Z") : row(LONG_ID, "2026-12-16T17:59:00Z")}]`, {
        status: 200,
        headers: {
          "content-type": "application/json",
          link: `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=v1_2>; rel="next"`,
        },
      });
    }) as typeof fetch;
    const app = createOctokit("t", { fetch: fakeFetch, quiet: true });

    const found = await deliveriesSince(app, new Date("2026-12-16T12:00:00Z"));
    expect(found.map((d) => d.id)).toEqual([LONG_ID]);
    expect(asked).toHaveLength(2);

    await redeliver(app, LONG_ID);
    expect(asked.at(-1)).toBe(`/app/hook/deliveries/${LONG_ID}/attempts`);
  });
});
