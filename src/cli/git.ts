import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseRepoName } from "../conventions/scopes.js";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export type Git = (...args: string[]) => Promise<string>;

/** Runs git in one directory. Arguments never pass through a shell. */
export function gitIn(cwd: string): Git {
  return async (...args) => {
    try {
      const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=off", ...args], {
        cwd,
        encoding: "utf8",
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      });
      return stdout;
    } catch (err) {
      const e = err as { code?: unknown; stderr?: string; message: string };
      if (e.code === "ENOENT") throw new Error("git is not installed, or not on your PATH.");
      throw new Error(e.stderr?.trim() || e.message);
    }
  };
}

/** The checkout's top directory, or an error a person can act on. */
export async function repositoryRoot(cwd: string): Promise<string> {
  try {
    return (await gitIn(cwd)("rev-parse", "--show-toplevel")).trim();
  } catch (err) {
    if (/not a git repository/i.test(String(err))) throw new Error("This folder is not a git repository.");
    throw err;
  }
}

/** "owner/repo" from a GitHub remote URL in any of git's spellings. */
export function repoFromRemote(url: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@|git:\/\/)(?:ssh\.)?github\.com(?::443)?[:/](.+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? parseRepoName(m[1]) : null;
}

/** The GitHub repository `origin` points to, or null. */
export async function originRepo(cwd: string): Promise<string | null> {
  try {
    return repoFromRemote(await gitIn(cwd)("remote", "get-url", "origin"));
  } catch {
    return null;
  }
}
