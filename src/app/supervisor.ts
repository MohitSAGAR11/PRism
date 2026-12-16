import { Hono } from "hono";
import type { AppMode } from "./bootstrap.js";

const RETRY_MS = 60_000;

export interface AppSupervisor {
  /** Forwards to the App's routes once it runs; until then the webhook answers 503. */
  mount(app: Hono): void;
  installUrl(): string | null;
  stop(): Promise<void>;
}

/**
 * Starts App mode without letting it take the public demo down.
 *
 * The App needs its database; the demo does not. So when the first attempt
 * fails (the database is paused, or refuses this server's address), the server
 * starts anyway and tries again every minute.
 */
export async function superviseApp(
  start: () => Promise<AppMode>,
  log: (entry: Record<string, unknown>) => void,
  retryMs = RETRY_MS,
): Promise<AppSupervisor> {
  let running: { mode: AppMode; routes: Hono } | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const attempt = async (): Promise<void> => {
    try {
      const mode = await start();
      if (stopped) return await mode.stop();
      const routes = new Hono();
      try {
        mode.mount(routes);
      } catch (err) {
        await mode.stop(); // or the retry would leave a second set of timers running
        throw err;
      }
      running = { mode, routes };
    } catch (err) {
      log({
        msg: "app.start_failed",
        retryInSec: retryMs / 1000,
        hint: "Check MONGODB_URL, and that the database accepts connections from this server's address.",
        error: err instanceof Error ? err.message : String(err),
      });
      if (stopped) return;
      timer = setTimeout(() => void attempt(), retryMs);
      timer.unref();
    }
  };
  await attempt();

  return {
    mount(app) {
      app.all("/api/*", async (c, next) => {
        if (!running) {
          if (c.req.path === "/api/github/webhook") return c.json({ error: "the App is starting" }, 503);
          return next();
        }
        const res = await running.routes.fetch(c.req.raw, c.env);
        if (res.status === 404 && res.headers.get("content-type")?.startsWith("text/plain")) return next();
        return res;
      });
    },
    installUrl: () => running?.mode.installUrl ?? null,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running?.mode.stop();
    },
  };
}
