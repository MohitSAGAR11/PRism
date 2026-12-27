import type { PullRequestInfo } from "./pr.js";

/** What GitHub calls someone who belongs to the repository. */
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * Whether an `author_association` is one to take somebody's word on. Everyone
 * else, including when GitHub says nothing, is an outsider.
 */
export function isTrustedAuthor(association: unknown): boolean {
  return typeof association === "string" && TRUSTED_ASSOCIATIONS.has(association);
}

/**
 * Whether only people who belong to the repository can push to a pull request.
 * The author alone does not say so: a maintainer can open one from an outsider's
 * fork, and the outsider can still push to it.
 */
export function isTrustedPull(pr: PullRequestInfo): boolean {
  return isTrustedAuthor(pr.authorAssociation) && (!pr.isFork || pr.headOwner === pr.author);
}
