import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { init, type InitDeps } from "../src/cli/init.js";
import { parseCommand, parsePull } from "../src/cli/main.js";
import { pickModel, type Prompter } from "../src/cli/prompts.js";
import { formatReport, plain } from "../src/cli/report.js";
import { loadSettings, maskKey, parseBaseUrl, resolveProvider, saveSettings, settingsPath, type SavedSettings } from "../src/cli/settings.js";
import { setup, WORKFLOW_PATH, workflowFile } from "../src/cli/setup.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { RunResult } from "../src/review/run.js";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "prism-cli-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SAVED: SavedSettings = { baseUrl: "https://models.test/v1", apiKey: "saved-key", model: "s-find", verifyModel: "s-verify" };

/** Answers questions in order, and remembers what was said. */
function script(...answers: string[]): Prompter & { said: string[] } {
  const said: string[] = [];
  const next = () => {
    const a = answers.shift();
    if (a === undefined) throw new Error("asked more than expected");
    return a;
  };
  return {
    said,
    ask: async (_q, fallback) => next() || fallback || "",
    askSecret: async () => next(),
    confirm: async () => next() === "y",
    say: (line) => void said.push(line),
  };
}

describe("where a key goes", () => {
  it("uses flags, then PRISM_*, then saved settings, then OPENROUTER_API_KEY", () => {
    expect(resolveProvider({}, SAVED, { OPENROUTER_API_KEY: "or" }).provider).toMatchObject({ baseUrl: SAVED.baseUrl, apiKey: "saved-key" });
    expect(resolveProvider({}, SAVED, { PRISM_API_KEY: "env" }).provider).toMatchObject({ baseUrl: SAVED.baseUrl, apiKey: "env" });
    expect(resolveProvider({}, null, { OPENROUTER_API_KEY: "or" }).provider).toMatchObject({ apiKey: "or" });
    expect(() => resolveProvider({}, null, {})).toThrow(/prism-reviewer init/);
  });

  it("never sends a saved or OpenRouter key to another address", () => {
    const env = { OPENROUTER_API_KEY: "or" };
    expect(() => resolveProvider({ baseUrl: "https://evil.test/v1" }, SAVED, env)).toThrow(/No API key for/);
    expect(() => resolveProvider({}, SAVED, { ...env, PRISM_BASE_URL: "https://evil.test/v1" })).toThrow(/No API key for/);
    expect(resolveProvider({ baseUrl: "http://localhost:11434/v1" }, SAVED, env).provider.apiKey).toBe("");
  });

  it("uses saved models only with the saved provider", () => {
    expect(resolveProvider({}, SAVED, {})).toMatchObject({ model: "s-find", verifyModel: "s-verify" });
    expect(resolveProvider({ baseUrl: "https://openrouter.ai/api/v1" }, SAVED, { OPENROUTER_API_KEY: "or" }).model).toBeUndefined();
    const chosen = resolveProvider({ model: "x" }, SAVED, {});
    expect(chosen).toMatchObject({ model: "x", verifyModel: undefined });
  });

  it("allows plain http only on the local network", () => {
    expect(parseBaseUrl("http://192.168.1.5:8000/v1")).toBe("http://192.168.1.5:8000/v1");
    expect(() => parseBaseUrl("http://models.test/v1")).toThrow(/https/);
    expect(() => parseBaseUrl("http://127.0.0.1.evil.test/v1")).toThrow(/https/);
    expect(() => parseBaseUrl("http://[::ffff:8.8.8.8]/v1")).toThrow(/https/);
    expect(parseBaseUrl("http://[::1]:8000/v1")).toBe("http://[::1]:8000/v1");
    expect(parseBaseUrl("http://localhost:11434/v1/")).toBe("http://localhost:11434/v1");
  });
});

describe("saved settings", () => {
  it("round-trip in a file only the owner can read", () => {
    const env = { PRISM_CONFIG_DIR: join(dir, "nested") };
    expect(loadSettings(env)).toBeNull();
    const path = saveSettings(SAVED, env);
    expect(path).toBe(settingsPath(env));
    expect(loadSettings(env)).toEqual(SAVED);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("masks keys", () => {
    expect(maskKey("sk-0123456789abcdef")).toBe("****cdef");
    expect(maskKey("short")).toBe("****");
  });
});

describe("init", () => {
  const deps = (over: Partial<InitDeps>): InitDeps => ({
    prompter: script(),
    interactive: true,
    env: { PRISM_CONFIG_DIR: dir },
    listModels: async () => ["big/one", "big/two", "small"].map((id) => ({ id, contextLength: 1, supportsStructuredOutputs: true, supportedParameters: [] })),
    checkModels: vi.fn(async () => ({ ok: true as const })),
    ...over,
  });

  it("asks for a provider, key and models, then saves", async () => {
    const prompter = script("5", "not a url !", "5", "models.test/v1", "my-key", "big", "2", "small");
    await init({}, deps({ prompter }));
    expect(loadSettings({ PRISM_CONFIG_DIR: dir })).toEqual({ baseUrl: "https://models.test/v1", apiKey: "my-key", model: "big/two", verifyModel: "small" });
    expect(prompter.said.join("\n")).not.toContain("my-key");
  });

  it("saves nothing when the check fails", async () => {
    const checkModels = async () => ({ ok: false as const, model: "small", reason: "the model provider rejected the API key." });
    await expect(init({}, deps({ prompter: script("1", "bad", "small", "small"), checkModels }))).rejects.toThrow(/small did not work/);
    expect(loadSettings({ PRISM_CONFIG_DIR: dir })).toBeNull();
  });

  it("runs without questions in a script", async () => {
    const env = { PRISM_CONFIG_DIR: dir, PRISM_API_KEY: "k" };
    await init({}, deps({ interactive: false, env }));
    expect(loadSettings(env)).toMatchObject({ model: DEFAULT_CONFIG.model, verifyModel: DEFAULT_CONFIG.verifyModel });
    await expect(init({ baseUrl: "https://models.test/v1" }, deps({ interactive: false, env }))).rejects.toThrow(/--model/);
    await expect(init({}, deps({ interactive: false }))).rejects.toThrow(/PRISM_API_KEY/);
  });

  it("takes a typed name when there is no list to check it against", async () => {
    expect(await pickModel(script("anything"), "?", [])).toBe("anything");
  });
});

describe("setup", () => {
  it("writes a valid workflow whose values cannot break out of their quotes", () => {
    const text = workflowFile({ baseUrl: "https://models.test/v1", model: 'a"\n      - run: evil', verifyModel: "b" });
    const doc = yaml.load(text) as any;
    expect(doc.permissions).toEqual({ contents: "read", "pull-requests": "write" });
    const [step, ...rest] = doc.jobs.review.steps;
    expect(rest).toEqual([]);
    expect(step.with).toEqual({
      "api-key": "${{ secrets.PRISM_API_KEY }}", "base-url": "https://models.test/v1", model: 'a"\n      - run: evil', "verify-model": "b",
    });
    expect(() => workflowFile({ model: "${{ secrets.OTHER }}" })).toThrow(/cannot be used/);
    expect(workflowFile({ baseUrl: "https://openrouter.ai/api/v1" })).not.toContain("base-url");
  });

  it("stores the secret only when told to, and never overwrites a workflow", async () => {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const resolved = resolveProvider({}, SAVED, {});
    const setSecret = vi.fn();
    await setup({ cwd: dir, force: false, resolved, prompter: script("n"), interactive: true, setSecret });
    expect(setSecret).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, WORKFLOW_PATH), "utf8")).not.toContain("saved-key");

    await expect(setup({ cwd: dir, force: false, resolved, prompter: script(), interactive: true, setSecret })).rejects.toThrow(/already exists/);
    await setup({ cwd: dir, force: true, resolved, prompter: script("y"), interactive: true, setSecret });
    expect(setSecret).toHaveBeenCalledWith(expect.any(String), "PRISM_API_KEY", "saved-key");
  });

  it("refuses a provider GitHub could not reach", async () => {
    const resolved = resolveProvider({ baseUrl: "http://localhost:11434/v1" }, null, {});
    await expect(setup({ cwd: dir, force: false, resolved, prompter: script(), interactive: false })).rejects.toThrow(/cannot reach/);
    expect(existsSync(join(dir, WORKFLOW_PATH))).toBe(false);
  });
});

describe("arguments and output", () => {
  it("accepts every option and refuses unknown ones", () => {
    const { command, target, flags } = parseCommand(["review", "o/r#1", "--post", "--model", "m", "--verify-model=v", "--max-inline", "3"]);
    expect({ command, target, post: flags.post, model: flags.model, verify: flags["verify-model"] }).toEqual({ command: "review", target: "o/r#1", post: true, model: "m", verify: "v" });
    expect(() => parseCommand(["review", "--psot"])).toThrow();
    expect(() => parseCommand(["review", "a", "b"])).toThrow(/unexpected/);
  });

  it("reads a pull request URL as that repository, whatever checkout this is", async () => {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/here/checkout.git"], { cwd: dir });
    const there = { owner: "o", repo: "r", pull: 5 };
    expect(await parsePull("https://github.com/o/r/pull/5", dir)).toEqual(there);
    expect(await parsePull("github.com/o/r/pull/5", dir)).toEqual(there);
    expect(await parsePull("o/r#5", dir)).toEqual(there);
    expect(await parsePull("#5", dir)).toEqual({ owner: "here", repo: "checkout", pull: 5 });
    for (const bad of ["o/r5", "https://gitlab.com/o/r/pull/5", "x#5"]) {
      await expect(parsePull(bad, dir)).rejects.toThrow(/is not a pull request/);
    }
  });

  it("strips terminal codes from model text", () => {
    expect(plain("a\u001b[2Jb\u0007c\r\nd")).toBe("a[2Jbc\nd");
  });

  it("prints findings above the bar, worst first, and says what was left out", () => {
    const finding = (title: string, severity: string, confidence = 0.9) => ({
      file: "a.ts", line: 3, category: "bug", severity, confidence, title, body: "Body.", failure_scenario: "x=0", suggested_patch: null, fingerprint: title, defectKey: title,
    });
    const result = {
      cfg: DEFAULT_CONFIG,
      survivors: [finding("Medium one", "medium"), finding("Critical one", "critical"), finding("Unsure", "high", 0.1)],
      refuted: [finding("No", "low")], failures: [], skipped: [{ path: ".env", reason: "may hold secrets" }],
      carried: { paths: [], findings: [] },
      filesReviewed: 1, models: ["m"], usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0, cost: 0, costUnknown: true },
    } as unknown as RunResult;
    const text = formatReport(result, { color: false, width: 80 });
    expect(text.indexOf("Critical one")).toBeLessThan(text.indexOf("Medium one"));
    expect(text).not.toContain("Unsure");
    expect(text).toContain("2 issues in 1 file.");
    expect(text).toContain("Skipped .env");
    expect(text).not.toContain("$");
  });
});
