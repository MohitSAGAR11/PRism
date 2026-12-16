/**
 * A scope is the storage key for one set of rules. Two kinds:
 *
 *   installation:<id>:<owner/repo>  a repository whose rules one installation
 *                                   uses: its own, or a public one it borrows
 *                                   conventions from. Never shared, because each
 *                                   account's own model writes these rules.
 *   repository:<owner/repo>         learned by the CLI with a personal token,
 *                                   without the App.
 *
 * GitHub repository names are case-insensitive, so scopes are lowercased: a
 * source typed as "Redis/Redis" and one typed as "redis/redis" share rules.
 */

export function installationScope(installationId: number, repository: string): string {
  return `installation:${installationId}:${repository}`.toLowerCase();
}

export function repositoryScope(repository: string): string {
  return `repository:${repository}`.toLowerCase();
}

/** Prefix of every scope an installation owns; used when it is uninstalled. */
export function installationPrefix(installationId: number): string {
  return `installation:${installationId}:`;
}

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * Accept "owner/repo" or a github.com URL to a repository; return "owner/repo"
 * or null. Everything a user types as a source goes through here.
 */
export function parseRepoName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const fromUrl = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+\/[^/\s]+)$/i.exec(trimmed);
  const name = fromUrl ? fromUrl[1]! : trimmed;
  if (!REPO_NAME.test(name)) return null;
  const [, repo] = name.split("/");
  if (repo === "." || repo === "..") return null;
  return name;
}
