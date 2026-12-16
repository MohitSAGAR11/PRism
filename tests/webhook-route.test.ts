import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ReviewQueue } from "../src/app/review-queue.js";
import { createDispatcher, mountWebhook } from "../src/app/routes.js";
import type { WebhookTask } from "../src/app/webhook.js";
import { MemoryConventionStore } from "../src/conventions/memory-store.js";
import type { LearningTriggers } from "../src/conventions/triggers.js";

const SECRET = "webhook-secret-for-tests";

function post(app: Hono, event: string, payload: unknown, opts: { delivery?: string; secret?: string; raw?: string } = {}) {
  const body = opts.raw ?? JSON.stringify(payload);
  const signature = "sha256=" + createHmac("sha256", opts.secret ?? SECRET).update(body).digest("hex");
  return app.request("/api/github/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": opts.delivery ?? crypto.randomUUID(),
      "x-hub-signature-256": signature,
    },
    body,
  });
}

const opened = {
  action: "opened",
  installation: { id: 1 },
  repository: { full_name: "o/app" },
  pull_request: { number: 3, draft: false, head: { sha: "abc" } },
};

function setup() {
  const dispatch = vi.fn(async (_task: WebhookTask) => {});
  const app = new Hono();
  mountWebhook(app, { secret: SECRET, dispatch, log: () => {} });
  return { app, dispatch };
}

describe("POST /api/github/webhook", () => {
  it("accepts a signed pull_request event with 202 and dispatches a review", async () => {
    const { app, dispatch } = setup();
    const res = await post(app, "pull_request", opened);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: "review" });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ kind: "review", pull: 3 }));
  });

  it("rejects a bad signature without dispatching", async () => {
    const { app, dispatch } = setup();
    const res = await post(app, "pull_request", opened, { secret: "wrong-secret-entirely" });
    expect(res.status).toBe(401);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects signed non-JSON with 400", async () => {
    const { app } = setup();
    expect((await post(app, "pull_request", null, { raw: "not json" })).status).toBe(400);
  });

  it("answers 200 for ignored events and repeated deliveries", async () => {
    const { app, dispatch } = setup();
    expect((await post(app, "ping", { zen: "hi" })).status).toBe(200);
    await post(app, "pull_request", opened, { delivery: "same-id" });
    const again = await post(app, "pull_request", opened, { delivery: "same-id" });
    expect(await again.json()).toEqual({ duplicate: true });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("uninstalling", () => {
  const uninstalled = { action: "deleted", installation: { id: 1 } };

  it("answers 500 when the data could not be deleted, so GitHub's resend tries again", async () => {
    const { app, dispatch } = setup();
    dispatch.mockRejectedValueOnce(new Error("database is down"));
    expect((await post(app, "installation", uninstalled, { delivery: "gone" })).status).toBe(500);
    expect((await post(app, "installation", uninstalled, { delivery: "gone" })).status).toBe(202);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("deletes the rules even when deleting the key fails, and still reports it", async () => {
    const store = new MemoryConventionStore();
    const deleteInstallation = vi.spyOn(store, "deleteInstallation");
    const dispatch = createDispatcher({
      queue: new ReviewQueue(1),
      review: async () => {},
      triggers: {} as LearningTriggers,
      store,
      accounts: { delete: () => Promise.reject(new Error("database is down")) },
    });
    await expect(dispatch({ kind: "uninstalled", installationId: 1 })).rejects.toThrow("database is down");
    expect(deleteInstallation).toHaveBeenCalledWith(1);
  });
});

describe("createDispatcher", () => {
  it("routes each task kind to its handler", async () => {
    const triggers = { onMerged: vi.fn(async () => {}), onInstalled: vi.fn(async () => {}) };
    const store = new MemoryConventionStore();
    const deleteInstallation = vi.spyOn(store, "deleteInstallation");
    const review = vi.fn(async () => {});
    const accounts = { delete: vi.fn(async () => {}) };
    const dispatch = createDispatcher({
      queue: new ReviewQueue(1),
      review,
      triggers: triggers as unknown as LearningTriggers,
      store,
      accounts,
    });

    await dispatch({ kind: "review", installationId: 1, repository: "O/App", pull: 3, headSha: "x" });
    await dispatch({ kind: "learn-merged", installationId: 1, repository: "o/app" });
    await dispatch({ kind: "learn-installed", installationId: 1, repositories: ["o/app"] });
    await dispatch({ kind: "uninstalled", installationId: 1 });
    await dispatch({ kind: "ignore", reason: "x" });

    expect(review).toHaveBeenCalledTimes(1);
    expect(triggers.onMerged).toHaveBeenCalledWith(1, "o/app");
    expect(triggers.onInstalled).toHaveBeenCalledWith(1, ["o/app"]);
    expect(deleteInstallation).toHaveBeenCalledWith(1);
    expect(accounts.delete).toHaveBeenCalledWith(1);
  });
});
