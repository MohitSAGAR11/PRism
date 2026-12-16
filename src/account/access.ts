import { createHash } from "node:crypto";

/**
 * Who may change an installation's API key and URL.
 *
 * That URL receives the code of every repository in the installation, so write
 * access to one of them is not enough: it takes admin access to all of them.
 * At sign-in GitHub tells us which repositories the user administers; a
 * fingerprint of that set goes in the session. It is compared with the
 * installation's current repositories, so one repository they do not administer
 * (or cannot even see) makes the two differ.
 */
export function repoSetFingerprint(repoIds: number[]): string {
  const ids = [...new Set(repoIds)].sort((a, b) => a - b);
  return createHash("sha256").update(ids.join(",")).digest("base64url").slice(0, 22);
}

/** Admin rights must have been read from GitHub at most this long ago. */
export const ADMIN_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export interface AdminClaim {
  /** Installation id to the fingerprint of the repositories the user administers. */
  adminOf: Record<string, string>;
  signedInAt: number;
}

export function mayManageKey(claim: AdminClaim, installationId: number, repoIds: number[], now: number): boolean {
  if (repoIds.length === 0 || now - claim.signedInAt > ADMIN_CHECK_TTL_MS) return false;
  return claim.adminOf[String(installationId)] === repoSetFingerprint(repoIds);
}
