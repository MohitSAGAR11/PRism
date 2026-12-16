import type OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { openRouter } from "../src/llm/provider.js";
import type { ReviewedFinding } from "../src/review/schema.js";

vi.mock("../src/llm/complete.js", () => ({
  completeStructured: vi.fn(async () => {
    throw new Error("402 This request would exceed your available credits");
  }),
}));

const { verify } = await import("../src/review/verify.js");

const finding: ReviewedFinding = {
  file: "src/app.ts",
  line: 2,
  category: "bug",
  severity: "high",
  confidence: 0.9,
  title: "Off-by-one in the loop bound",
  body: "The loop reads one past the end.",
  failure_scenario: "items=[1] reads items[1], which is undefined.",
  suggested_patch: null,
  fingerprint: "abc123",
};

describe("verify when the model call fails", () => {
  it("keeps the finding with capped confidence and reports why", async () => {
    const progress: string[] = [];
    const result = await verify({
      client: {} as OpenAI,
      provider: openRouter("sk-or-test"),
      cfg: { ...DEFAULT_CONFIG },
      findings: [finding],
      contextsByPath: new Map(),
      onProgress: (m) => progress.push(m),
    });

    expect(result.survivors).toHaveLength(1);
    expect(result.survivors[0]?.confidence).toBe(0.5);
    // The reason must be visible: a silent failure here once demoted every
    // finding below the reporting bar with no hint that credits had run out.
    expect(progress.some((m) => m.includes("verification failed") && m.includes("402"))).toBe(true);
  });
});
