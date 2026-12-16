import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { classifyEvent, verifySignature } from "../src/app/webhook.js";

const SECRET = "webhook-secret-for-tests";
const sign = (body: string, secret = SECRET) =>
  "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const bytes = (s: string) => new TextEncoder().encode(s);

describe("verifySignature", () => {
  const body = '{"hello":"world"}';

  it("accepts GitHub's signature over the raw body", () => {
    expect(verifySignature(SECRET, bytes(body), sign(body))).toBe(true);
  });

  it("rejects a wrong secret, a changed body, and malformed headers", () => {
    expect(verifySignature(SECRET, bytes(body), sign(body, "other-secret"))).toBe(false);
    expect(verifySignature(SECRET, bytes(body + " "), sign(body))).toBe(false);
    expect(verifySignature(SECRET, bytes(body), undefined)).toBe(false);
    expect(verifySignature(SECRET, bytes(body), "sha1=abc")).toBe(false);
    expect(verifySignature(SECRET, bytes(body), "sha256=short")).toBe(false);
  });

  it("rejects everything when no secret is configured", () => {
    expect(verifySignature("", bytes(body), sign(body, ""))).toBe(false);
  });
});

function prEvent(action: string, pr: Record<string, unknown> = {}) {
  return {
    action,
    installation: { id: 7 },
    repository: { full_name: "Octo/App" },
    pull_request: { number: 12, draft: false, merged: false, head: { sha: "abc123" }, ...pr },
  };
}

describe("classifyEvent", () => {
  it.each(["opened", "synchronize", "ready_for_review"])("reviews on %s", (action) => {
    expect(classifyEvent("pull_request", prEvent(action))).toEqual({
      kind: "review",
      installationId: 7,
      repository: "Octo/App",
      pull: 12,
      headSha: "abc123",
    });
  });

  it("reviews a reopened pull request even if nothing changed", () => {
    expect(classifyEvent("pull_request", prEvent("reopened"))).toMatchObject({ kind: "review", again: true });
  });

  it("skips drafts and unrelated actions", () => {
    expect(classifyEvent("pull_request", prEvent("opened", { draft: true })).kind).toBe("ignore");
    expect(classifyEvent("pull_request", prEvent("labeled")).kind).toBe("ignore");
  });

  it("learns on merge but not on a plain close", () => {
    expect(classifyEvent("pull_request", prEvent("closed", { merged: true }))).toEqual({
      kind: "learn-merged",
      installationId: 7,
      repository: "Octo/App",
    });
    expect(classifyEvent("pull_request", prEvent("closed")).kind).toBe("ignore");
  });

  it("learns the repositories of a new installation", () => {
    const task = classifyEvent("installation", {
      action: "created",
      installation: { id: 9 },
      repositories: [{ full_name: "a/b" }, { full_name: "c/d" }],
    });
    expect(task).toEqual({ kind: "learn-installed", installationId: 9, repositories: ["a/b", "c/d"] });
  });

  it("learns repositories added later, and forgets on uninstall", () => {
    expect(
      classifyEvent("installation_repositories", {
        action: "added",
        installation: { id: 9 },
        repositories_added: [{ full_name: "e/f" }],
      }),
    ).toEqual({ kind: "learn-installed", installationId: 9, repositories: ["e/f"] });
    expect(classifyEvent("installation", { action: "deleted", installation: { id: 9 } })).toEqual({
      kind: "uninstalled",
      installationId: 9,
    });
  });

  it("ignores malformed payloads and unknown events instead of throwing", () => {
    expect(classifyEvent("pull_request", { action: "opened" }).kind).toBe("ignore");
    expect(classifyEvent("push", {}).kind).toBe("ignore");
    expect(classifyEvent("ping", { zen: "x" }).kind).toBe("ignore");
  });
});
