import { execFileSync } from "node:child_process";

/**
 * A personal GitHub token for local tools: GITHUB_TOKEN / GH_TOKEN, else the
 * `gh auth login` session. Shared by the review CLI and the learn CLI.
 */
export function localGitHubToken(): string {
  const fromEnv = process.env["GITHUB_TOKEN"] ?? process.env["GH_TOKEN"];
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error("No GITHUB_TOKEN set and `gh auth token` failed. Run `gh auth login`.");
  }
}
