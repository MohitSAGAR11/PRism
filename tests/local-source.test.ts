import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type OpenAI from "openai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repoFromRemote } from "../src/cli/git.js";
import { additionPatch, localSource, looksSecret, parseNameStatus, splitPatches } from "../src/cli/local-source.js";
import { ModelUnavailableError } from "../src/llm/errors.js";
import { reviewSource } from "../src/review/run.js";

// Each test starts several git processes, which is slow on Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-qm", message);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "prism-git-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.test");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  write("src/a.ts", "one\ntwo\nthree\n");
  write("old name.ts", "alpha\nbeta\ngamma\ndelta\n");
  write("gone.ts", "bye\n");
  write("CLAUDE.md", "Use tabs.");
  commit("start");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("localSource", () => {
  it("reads uncommitted work: edits, renames, deletions and new files", async () => {
    write("src/a.ts", "one\nTWO\nthree\n");
    git("mv", "old name.ts", "new näme.ts");
    git("rm", "-q", "gone.ts");
    write("src/new.ts", "fresh\nfile\n");
    const source = await localSource({ cwd: join(dir, "src") }); // from a subfolder
    const files = await source.changedFiles();
    const by = new Map(files.map((f) => [f.path, f]));
    expect([...by.keys()].sort()).toEqual(["gone.ts", "new näme.ts", "src/a.ts", "src/new.ts"]);
    expect(by.get("gone.ts")?.status).toBe("removed");
    expect(by.get("new näme.ts")?.status).toBe("renamed");
    expect([...by.get("src/a.ts")!.addedLines]).toEqual([2]);
    expect([...by.get("src/new.ts")!.addedLines]).toEqual([1, 2]);
    expect(await source.readFile("src/a.ts")).toBe("one\nTWO\nthree\n");
    expect(await source.listDirectory("")).toContain("CLAUDE.md");
    expect(source.pr).toMatchObject({ title: "Uncommitted changes on main", author: "Dev", number: 0 });
  });

  it("with --staged sees only the index, even when the file changed again", async () => {
    write("src/a.ts", "staged\ntwo\nthree\n");
    git("add", "src/a.ts");
    write("src/a.ts", "later\ntwo\nthree\n");
    write("src/new.ts", "untracked\n");
    const source = await localSource({ cwd: dir, staged: true });
    expect((await source.changedFiles()).map((f) => f.path)).toEqual(["src/a.ts"]);
    expect(await source.readFile("src/a.ts")).toContain("staged");
  });

  it("with a clean tree compares the branch with where it left main", async () => {
    git("switch", "-qc", "feature");
    write("src/b.ts", "feature\n");
    commit("Add b");
    git("switch", "-q", "main");
    write("src/main-only.ts", "x\n");
    commit("Unrelated");
    git("switch", "-q", "feature");
    const source = await localSource({ cwd: dir });
    expect((await source.changedFiles()).map((f) => f.path)).toEqual(["src/b.ts"]);
    expect(source.pr.title).toBe("Changes on feature since main");
    expect(source.pr.body).toContain("Add b");
  });

  it("holds back files that look like secrets", async () => {
    write(".env", "API_KEY=very-secret\n");
    write("src/a.ts", "changed\n");
    const source = await localSource({ cwd: dir });
    expect(JSON.stringify(await source.changedFiles())).not.toContain("very-secret");
    expect(source.excluded).toEqual([{ path: ".env", reason: expect.stringContaining("secrets") }]);
    for (const path of ["a/.env.local", "key.pem", ".ssh/id_rsa", ".npmrc"]) expect(looksSecret(path)).toBe(true);
    for (const path of [".env.example", "src/env.ts", "keyboard.ts"]) expect(looksSecret(path)).toBe(false);
  });

  it("works before the first commit, and is not confused by the user's git settings", async () => {
    rmSync(join(dir, ".git"), { recursive: true });
    git("init", "-q");
    git("config", "diff.noprefix", "true");
    git("config", "color.ui", "always");
    git("add", "src/a.ts");
    const source = await localSource({ cwd: dir, staged: true });
    expect([...(await source.changedFiles())[0]!.addedLines]).toEqual([1, 2, 3]);
  });

  it("does not follow a symlink out of the repository", async () => {
    const outside = mkdtempSync(join(tmpdir(), "prism-out-"));
    writeFileSync(join(outside, "secret.txt"), "outside");
    try {
      symlinkSync(outside, join(dir, "link"), "junction");
      const source = await localSource({ cwd: dir }).catch(() => null);
      const reader = source ?? (write("src/a.ts", "x\n"), await localSource({ cwd: dir }));
      expect(await reader.readFile("link/secret.txt")).toBeNull();
      expect(await reader.listDirectory("link")).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("explains itself when it cannot run", async () => {
    await expect(localSource({ cwd: dir })).rejects.toThrow(/Nothing to review/);
    await expect(localSource({ cwd: dir, base: "nope" })).rejects.toThrow(/"nope" is not a branch/);
    await expect(localSource({ cwd: dir, base: "--output=x" })).rejects.toThrow(/is not a branch/);
    await expect(localSource({ cwd: dir, base: "main", staged: true })).rejects.toThrow(/not both/);
  });

  it("refuses a folder that is not a repository, or only part of a home folder that is", async () => {
    vi.stubEnv("GIT_CEILING_DIRECTORIES", tmpdir());
    const bare = mkdtempSync(join(tmpdir(), "prism-none-"));
    try {
      await expect(localSource({ cwd: bare })).rejects.toThrow(/not a git repository/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(bare, { recursive: true, force: true });
    }
    write("src/a.ts", "x\n");
    const root = git("rev-parse", "--show-toplevel").trim();
    await expect(localSource({ cwd: join(dir, "src"), home: root })).rejects.toThrow(/home folder/);
  });

  it("refuses a flood of untracked files", async () => {
    for (let i = 0; i < 201; i += 1) write(`many/${i}.txt`, "x");
    await expect(localSource({ cwd: dir })).rejects.toThrow(/201 files git does not know about/);
  });
});

describe("reviewSource on local changes", () => {
  const provider = { baseUrl: "https://local-review.test/v1", apiKey: "k", fetch: (async () => new Response("{}", { status: 500 })) as never };
  const client = (answer: () => unknown) =>
    ({ chat: { completions: { create: async () => answer() } } }) as unknown as OpenAI;

  it("runs the whole pipeline without GitHub", async () => {
    write("src/a.ts", "one\nTWO\nthree\n");
    const finding = {
      file: "src/a.ts", line: 2, category: "bug", severity: "high", confidence: 0.95,
      title: "Wrong case", body: "b", failure_scenario: "f", suggested_patch: null,
    };
    const answers = [{ findings: [finding] }, { reason: "real", conclusion: "finding_is_correct", corrected_severity: null, corrected_confidence: null }];
    const result = await reviewSource(await localSource({ cwd: dir }), {
      client: client(() => ({ model: "m", choices: [{ message: { content: JSON.stringify(answers.shift()) } }] })),
      provider, inputs: { model: "m" }, dryRun: true,
    });
    expect(result.survivors.map((f) => f.title)).toEqual(["Wrong case"]);
    expect(result.posted).toBe(false);
  });

  it("fails loudly when no model call worked, instead of reporting no issues", async () => {
    write("src/a.ts", "x\n");
    const broken = client(() => { throw Object.assign(new Error("401 bad key"), { status: 401 }); });
    const run = reviewSource(await localSource({ cwd: dir }), { client: broken, provider, inputs: { model: "m" }, dryRun: true });
    await expect(run).rejects.toBeInstanceOf(ModelUnavailableError);
  });

  it("fails loudly when issues were found but none could be checked", async () => {
    write("src/a.ts", "x\n");
    const finding = {
      file: "src/a.ts", line: 1, category: "bug", severity: "high", confidence: 0.95,
      title: "Broken", body: "b", failure_scenario: "f", suggested_patch: null,
    };
    let calls = 0;
    const halfBroken = client(() => {
      calls += 1;
      if (calls > 1) throw Object.assign(new Error("404 no such model"), { status: 404 });
      return { model: "m", choices: [{ message: { content: JSON.stringify({ findings: [finding] }) } }] };
    });
    const run = reviewSource(await localSource({ cwd: dir }), {
      client: halfBroken, provider, inputs: { model: "m", verifyModel: "typo" }, dryRun: true,
    });
    await expect(run).rejects.toThrow(/verify model typo: 404/);
  });

  it("asks for a model when the provider has no default", async () => {
    write("src/a.ts", "x\n");
    const run = reviewSource(await localSource({ cwd: dir }), { client: client(() => null), provider, dryRun: true });
    await expect(run).rejects.toThrow(/Choose a model/);
  });
});

describe("parsing git", () => {
  it("reads names, renames and odd characters", () => {
    expect(parseNameStatus("M\0a b\0R100\0old\0new\0")).toEqual([{ status: "M", path: "a b" }, { status: "R", path: "new", previous: "old" }]);
    expect(parseNameStatus("")).toEqual([]);
  });

  it("is not fooled by a diff inside a diff", () => {
    const raw = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+diff --git a/y b/y\ndiff --git a/z b/z\nBinary files differ\n";
    expect(splitPatches(raw)).toEqual(["@@ -1 +1 @@\n-a\n+diff --git a/y b/y", ""]);
    expect(additionPatch("a\nb")).toBe("@@ -0,0 +1,2 @@\n+a\n+b");
  });

  it.each([
    ["https://github.com/Octo/App.git", "Octo/App"],
    ["git@github.com:octo/app.git", "octo/app"],
    ["ssh://git@github.com/octo/app", "octo/app"],
    ["https://token@github.com/octo/app", "octo/app"],
    ["ssh://git@ssh.github.com:443/octo/app.git", "octo/app"],
    ["git@ssh.github.com:octo/app.git", "octo/app"],
    ["https://gitlab.com/octo/app", null],
    ["https://evil.test/github.com/octo/app", null],
  ])("finds the repository in %s", (url, expected) => {
    expect(repoFromRemote(url)).toBe(expected);
  });
});
