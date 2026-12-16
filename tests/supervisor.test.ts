import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppMode } from "../src/app/bootstrap.js";
import { superviseApp } from "../src/app/supervisor.js";

const mode = (): AppMode => ({
  installUrl: "https://github.com/apps/x/installations/new",
  mount: (app) => {
    app.post("/api/github/webhook", (c) => c.json({ accepted: "review" }, 202));
    app.get("/api/settings/missing", (c) => c.json({ error: "no such rule" }, 404));
  },
  stop: vi.fn(async () => undefined),
});

async function serverWith(start: () => Promise<AppMode>) {
  const log = vi.fn();
  const supervisor = await superviseApp(start, log, 1_000);
  const app = new Hono();
  supervisor.mount(app);
  app.all("/api/*", (c) => c.json({ error: "unknown" }, 404));
  app.get("*", (c) => c.text("the demo"));
  return { app, supervisor, log };
}
const hook = (app: Hono) => app.request("/api/github/webhook", { method: "POST", body: "{}" });

describe("superviseApp", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("serves the App's routes, and leaves every other path alone", async () => {
    const { app, supervisor } = await serverWith(async () => mode());
    expect((await hook(app)).status).toBe(202);
    expect(await (await app.request("/api/settings/missing")).json()).toEqual({ error: "no such rule" });
    expect(await (await app.request("/api/nope")).json()).toEqual({ error: "unknown" });
    expect(supervisor.installUrl()).toContain("/apps/x/");
  });

  it("keeps the demo up while the database is unreachable, then recovers by itself", async () => {
    const start = vi.fn<() => Promise<AppMode>>().mockRejectedValueOnce(new Error("SSL alert number 80")).mockResolvedValue(mode());
    const { app, supervisor, log } = await serverWith(start);

    expect(await (await app.request("/")).text()).toBe("the demo");
    expect((await hook(app)).status).toBe(503);
    expect(supervisor.installUrl()).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ msg: "app.start_failed", error: "SSL alert number 80" }));

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await hook(app)).status).toBe(202);
    expect(supervisor.installUrl()).not.toBeNull();
  });

  it("stops an App whose routes could not be mounted before starting another", async () => {
    const broken: AppMode = { ...mode(), mount: () => { throw new Error("bad route"); } };
    const start = vi.fn<() => Promise<AppMode>>().mockResolvedValueOnce(broken).mockResolvedValue(mode());
    const { app } = await serverWith(start);
    expect(broken.stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await hook(app)).status).toBe(202);
  });

  it("stops retrying once the server shuts down", async () => {
    const start = vi.fn<() => Promise<AppMode>>().mockRejectedValue(new Error("down"));
    const { supervisor } = await serverWith(start);
    await supervisor.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).toHaveBeenCalledOnce();
  });
});
