import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";

/**
 * The built web app.
 *
 * File names under /assets change with their content, so they are kept forever.
 * Everything else, the home page above all, must be rechecked on each visit:
 * without a header, browsers guess from its age and can show a months-old page
 * for days after a deploy.
 */
export function mountWeb(webRoot: string, onMissing: () => void): (app: Hono) => void {
  return (app) => {
    const indexPath = resolve(webRoot, "index.html");
    if (!existsSync(indexPath)) {
      onMissing();
      return;
    }
    const indexHtml = readFileSync(indexPath, "utf8");
    app.use("/*", async (c, next) => {
      await next();
      const isHashedFile = c.req.path.startsWith("/assets/") && !c.res.headers.get("content-type")?.startsWith("text/html");
      c.header("Cache-Control", isHashedFile && c.res.status === 200 ? "public, max-age=31536000, immutable" : "no-cache");
    });
    app.use("/*", serveStatic({ root: webRoot }));
    app.get("*", (c) => c.html(indexHtml));
  };
}
