import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mountWeb } from "../src/server/static.js";

describe("mountWeb", () => {
  let root: string;
  const app = new Hono();

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "prism-web-"));
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "index.html"), "<!doctype html><title>PRism</title>");
    writeFileSync(join(root, "assets", "index-abc123.js"), "export {};");
    mountWeb(root, vi.fn())(app);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const cacheControl = async (path: string) => (await app.request(path)).headers.get("cache-control");

  it.each(["/", "/index.html", "/setup"])("has browsers recheck %s, so a deploy shows up at once", async (path) => {
    expect(await cacheControl(path)).toBe("no-cache");
  });

  it("lets browsers keep files whose name changes with their content", async () => {
    expect(await cacheControl("/assets/index-abc123.js")).toContain("immutable");
  });

  it("does not cache the page sent in place of a missing file", async () => {
    expect(await cacheControl("/assets/index-old.js")).toBe("no-cache");
  });

  it("says so when the web app was not built", () => {
    const onMissing = vi.fn();
    mountWeb(join(root, "nowhere"), onMissing)(new Hono());
    expect(onMissing).toHaveBeenCalledOnce();
  });
});
