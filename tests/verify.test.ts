import type OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { ZERO_USAGE } from "../src/llm/client.js";
import { openRouter } from "../src/llm/provider.js";
import { VerdictResponseSchema, type ReviewedFinding } from "../src/review/schema.js";

vi.mock("../src/llm/complete.js", () => ({
  completeStructured: vi.fn(async () => {
    throw new Error("402 This request would exceed your available credits");
  }),
}));

const { completeStructured } = await import("../src/llm/complete.js");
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
  defectKey: "def456",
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

describe("verify when the model answers", () => {
  const answer = (conclusion: "finding_is_correct" | "finding_is_wrong") =>
    vi.mocked(completeStructured).mockResolvedValueOnce({
      value: { reason: "orders.length is 0, so the result is NaN.", conclusion, corrected_severity: null, corrected_confidence: 0.85 },
      usage: ZERO_USAGE,
      servedBy: "some/model",
    });
  const check = () =>
    verify({
      client: {} as OpenAI,
      provider: openRouter("sk-or-test"),
      cfg: { ...DEFAULT_CONFIG },
      findings: [finding],
      contextsByPath: new Map(),
    });

  it("keeps a finding the verifier calls correct, with its adjusted confidence", async () => {
    answer("finding_is_correct");
    const result = await check();
    expect(result.refuted).toHaveLength(0);
    expect(result.survivors[0]).toMatchObject({ confidence: 0.85, verdict: { refuted: false } });
  });

  it("drops a finding the verifier calls wrong, and keeps the reason", async () => {
    answer("finding_is_wrong");
    const result = await check();
    expect(result.survivors).toHaveLength(0);
    expect(result.refuted[0]?.verdict).toMatchObject({ refuted: true, reason: expect.stringContaining("NaN") });
  });

  it("asks for the reason before the conclusion, so the conclusion follows from it", () => {
    expect(Object.keys(VerdictResponseSchema.shape).slice(0, 2)).toEqual(["reason", "conclusion"]);
  });
});
