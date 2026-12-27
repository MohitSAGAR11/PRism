/** What GitHub calls someone who belongs to the repository. */
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * Whether an `author_association` is one to take somebody's word on. Everyone
 * else, including when GitHub says nothing, is an outsider.
 */
export function isTrustedAuthor(association: unknown): boolean {
  return typeof association === "string" && TRUSTED_ASSOCIATIONS.has(association);
}
