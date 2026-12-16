import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Webhook verification and routing. Pure: no network, no clock.
 *
 * GitHub signs every delivery with HMAC-SHA256 over the *exact raw bytes* of
 * the body, using the webhook secret you set on the App. Anyone can POST to a
 * public URL; only GitHub knows the secret. So the signature is checked before
 * the body is even parsed, against the raw bytes (re-serialising parsed JSON
 * would change whitespace and break the signature).
 */
export function verifySignature(secret: string, rawBody: Uint8Array, header: string | undefined): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"));
  const actual = Buffer.from(header);
  // timingSafeEqual: comparing in constant time leaks nothing about how many
  // leading characters an attacker's guess got right. It throws on unequal
  // lengths, hence the length check first.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Only the fields used are declared; zod drops the rest of GitHub's (large) payloads.
const Installation = z.object({ id: z.number().int().positive() });
const Repo = z.object({ full_name: z.string() });

const PullRequestEvent = z.object({
  action: z.string(),
  installation: Installation,
  repository: Repo,
  pull_request: z.object({
    number: z.number().int().positive(),
    draft: z.boolean().optional(),
    merged: z.boolean().nullable().optional(),
    head: z.object({ sha: z.string() }),
  }),
});

const InstallationEvent = z.object({
  action: z.string(),
  installation: Installation,
  repositories: z.array(Repo).optional(),
});

const InstallationReposEvent = z.object({
  action: z.string(),
  installation: Installation,
  repositories_added: z.array(Repo).optional(),
});

/** What a delivery asks the server to do. */
export type WebhookTask =
  | {
      kind: "review";
      installationId: number;
      repository: string;
      pull: number;
      headSha: string;
      /** Review even if this commit already was: reopening is how people ask for that. */
      again?: true;
    }
  | { kind: "learn-merged"; installationId: number; repository: string }
  | { kind: "learn-installed"; installationId: number; repositories: string[] }
  | { kind: "uninstalled"; installationId: number }
  | { kind: "ignore"; reason: string };

const REVIEW_ACTIONS = new Set(["opened", "synchronize", "reopened", "ready_for_review"]);

/**
 * Decide what a delivery means. Review on open/push/reopen/ready; skip drafts
 * (they get reviewed when marked ready, which saves model spend on work in
 * progress); learn on merge and on install; forget on uninstall.
 */
export function classifyEvent(event: string, payload: unknown): WebhookTask {
  switch (event) {
    case "pull_request": {
      const p = PullRequestEvent.safeParse(payload);
      if (!p.success) return { kind: "ignore", reason: "pull_request payload missing fields" };
      const { action, installation, repository, pull_request: pr } = p.data;
      if (action === "closed") {
        return pr.merged
          ? { kind: "learn-merged", installationId: installation.id, repository: repository.full_name }
          : { kind: "ignore", reason: "closed without merging" };
      }
      if (!REVIEW_ACTIONS.has(action)) return { kind: "ignore", reason: `pull_request.${action}` };
      if (pr.draft) return { kind: "ignore", reason: "draft pull request" };
      return {
        kind: "review",
        installationId: installation.id,
        repository: repository.full_name,
        pull: pr.number,
        headSha: pr.head.sha,
        ...(action === "reopened" ? { again: true as const } : {}),
      };
    }
    case "installation": {
      const p = InstallationEvent.safeParse(payload);
      if (!p.success) return { kind: "ignore", reason: "installation payload missing fields" };
      if (p.data.action === "deleted") return { kind: "uninstalled", installationId: p.data.installation.id };
      if (p.data.action !== "created") return { kind: "ignore", reason: `installation.${p.data.action}` };
      return {
        kind: "learn-installed",
        installationId: p.data.installation.id,
        repositories: (p.data.repositories ?? []).map((r) => r.full_name),
      };
    }
    case "installation_repositories": {
      const p = InstallationReposEvent.safeParse(payload);
      if (!p.success || p.data.action !== "added") return { kind: "ignore", reason: "not a repositories-added event" };
      return {
        kind: "learn-installed",
        installationId: p.data.installation.id,
        repositories: (p.data.repositories_added ?? []).map((r) => r.full_name),
      };
    }
    case "ping":
      return { kind: "ignore", reason: "ping" };
    default:
      return { kind: "ignore", reason: `event ${event} not handled` };
  }
}
