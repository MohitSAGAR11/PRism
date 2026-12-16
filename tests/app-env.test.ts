import { describe, expect, it } from "vitest";
import { loadAppEnv, normalizePrivateKey } from "../src/app/env.js";

const BASE = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY:
    "-----BEGIN RSA PRIVATE KEY-----\\nabc\\n-----END RSA PRIVATE KEY-----",
  GITHUB_WEBHOOK_SECRET: "a-long-enough-secret",
};

describe("loadAppEnv", () => {
  it("returns null when App mode is not configured", () => {
    expect(loadAppEnv({})).toBeNull();
  });

  it("parses a minimal App configuration with defaults", () => {
    const env = loadAppEnv(BASE)!;
    expect(env.appId).toBe("12345");
    expect(env.privateKey).toContain("\nabc\n");
    expect(env.oauth).toBeNull();
    expect(env.mongoUrl).toBeUndefined();
    expect(env.reviewsPerDay).toBe(100);
    expect(env.publicUrl).toBeUndefined();
    expect(env.maxConcurrentReviews).toBe(2);
    expect(env.reviewTimeoutMs).toBe(600_000);
  });

  it("rejects a short webhook secret with a readable message", () => {
    expect(() =>
      loadAppEnv({ ...BASE, GITHUB_WEBHOOK_SECRET: "short" }),
    ).toThrow(/GITHUB_WEBHOOK_SECRET/);
  });

  it("requires all sign-in variables together", () => {
    expect(() => loadAppEnv({ ...BASE, GITHUB_CLIENT_ID: "Iv1.x" })).toThrow(
      /all of/,
    );
    const env = loadAppEnv({
      ...BASE,
      GITHUB_CLIENT_ID: "Iv1.x",
      GITHUB_CLIENT_SECRET: "secret",
      SESSION_SECRET: "x".repeat(32),
    })!;
    expect(env.oauth?.clientId).toBe("Iv1.x");
  });

  it("will not store API keys in a database without a key to encrypt them", () => {
    const withDb = { ...BASE, MONGODB_URL: "mongodb://localhost" };
    expect(() => loadAppEnv(withDb)).toThrow(/ENCRYPTION_KEY is required/);
    expect(() => loadAppEnv({ ...withDb, ENCRYPTION_KEY: "short" })).toThrow(/ENCRYPTION_KEY/);
    expect(loadAppEnv({ ...withDb, ENCRYPTION_KEY: "k".repeat(32) })?.encryptionKey).toHaveLength(32);
  });

  it("finds its own address, preferring PUBLIC_URL", () => {
    const render = { ...BASE, RENDER_EXTERNAL_URL: "https://prism.onrender.com" };
    expect(loadAppEnv(render)?.publicUrl).toBe("https://prism.onrender.com");
    expect(loadAppEnv({ ...render, PUBLIC_URL: "https://prism.dev/" })?.publicUrl).toBe("https://prism.dev");
  });

  it("rejects a short session secret", () => {
    expect(() =>
      loadAppEnv({
        ...BASE,
        GITHUB_CLIENT_ID: "a",
        GITHUB_CLIENT_SECRET: "b",
        SESSION_SECRET: "short",
      }),
    ).toThrow(/SESSION_SECRET/);
  });
});

describe("normalizePrivateKey", () => {
  it("accepts quoted keys with escaped newlines and CRLF", () => {
    expect(normalizePrivateKey('"a\\nb"')).toBe("a\nb");
    expect(normalizePrivateKey("a\r\nb")).toBe("a\nb");
  });
});
