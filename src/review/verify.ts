import type OpenAI from "openai";
import type { Config } from "../config.js";
import { renderFileContext, type FileContext } from "../context/collect.js";
import { addUsage, ZERO_USAGE, type Usage } from "../llm/client.js";
import { completeStructured } from "../llm/complete.js";
import type { ModelProvider } from "../llm/provider.js";
import { mapPool } from "../util/pool.js";
import { redactSecrets } from "../util/redact.js";
import { buildVerifySystemPrompt, buildVerifyUserPrompt } from "./prompt.js";
import { clampConfidence, toVerdict, VerdictResponseSchema, type ReviewedFinding } from "./schema.js";

const VERIFY_CONCURRENCY = 4;
/** Reasoning counts towards this, and a cut-off answer is an unchecked finding. */
const VERIFY_MAX_TOKENS = 8_000;

export interface VerifyOptions {
  client: OpenAI;
  provider: ModelProvider;
  cfg: Config;
  findings: ReviewedFinding[];
  contextsByPath: Map<string, FileContext>;
  /** Repository conventions + team rules, so convention findings are judged against them. */
  conventions?: string;
  /** Code from other files that one finding rests on, or "". */
  related?: (finding: ReviewedFinding) => string;
  onProgress?: (message: string) => void;
  /** Called as each verdict lands, in completion order. Observational only. */
  onVerdict?: (finding: ReviewedFinding, refuted: boolean, reason: string) => void;
}

export interface VerifyResult {
  survivors: ReviewedFinding[];
  refuted: ReviewedFinding[];
  usage: Usage;
  servedBy: Set<string>;
  /** One message per finding whose check could not run. */
  errors: string[];
  /** Files holding a finding whose check could not run. */
  unchecked: string[];
}

/**
 * Second pass: try to knock every finding down before it reaches the PR.
 *
 * Runs on `verifyModel`, which defaults to the find model but is a separate
 * config key precisely so a team can point it at a different model and get an
 * independent opinion instead of one model grading its own homework.
 *
 * A verification that errors keeps the finding but caps its confidence -- an
 * infrastructure failure should not silently delete a real bug, nor promote an
 * unchecked one into an inline comment.
 */
export async function verify(opts: VerifyOptions): Promise<VerifyResult> {
  const system = buildVerifySystemPrompt(opts.conventions ?? "");
  const survivors: ReviewedFinding[] = [];
  const refuted: ReviewedFinding[] = [];
  const servedBy = new Set<string>();
  let usage = ZERO_USAGE;

  const errors: string[] = [];
  const unchecked: string[] = [];
  const verdicts = await mapPool(opts.findings, VERIFY_CONCURRENCY, async (finding, i) => {
    opts.onProgress?.(`verifying ${i + 1}/${opts.findings.length}: ${finding.title}`);
    const ctx = opts.contextsByPath.get(finding.file);
    const own = ctx ? renderFileContext(ctx) : "(file context unavailable)";
    const code = [own, opts.related?.(finding)].filter(Boolean).join("\n\n");
    try {
      const result = await completeStructured({
        client: opts.client,
        provider: opts.provider,
        model: opts.cfg.verifyModel,
        fallbackModels: opts.cfg.fallbackModels,
        system,
        user: buildVerifyUserPrompt(finding, code),
        schema: VerdictResponseSchema,
        schemaName: "verdict",
        effort: opts.cfg.effort,
        maxTokens: VERIFY_MAX_TOKENS,
      });
      const verdict = toVerdict(result.value);
      opts.onVerdict?.(finding, verdict.refuted, verdict.reason);
      return { verdict, usage: result.usage, servedBy: result.servedBy };
    } catch (err) {
      // Keep the reason visible: a silent failure here quietly demotes every
      // finding below the reporting bar.
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      errors.push(message);
      opts.onProgress?.(`verification failed for "${finding.title}": ${message}`);
      opts.onVerdict?.(finding, false, "verification call failed; confidence capped");
      return null;
    }
  });

  for (const [i, result] of verdicts.entries()) {
    const finding = opts.findings[i]!;

    if (!result) {
      unchecked.push(finding.file);
      survivors.push({
        ...finding,
        confidence: Math.min(finding.confidence, 0.5),
        verdict: {
          refuted: false,
          reason: "verification call failed; confidence capped",
          corrected_severity: null,
          corrected_confidence: null,
        },
      });
      continue;
    }

    usage = addUsage(usage, result.usage);
    servedBy.add(result.servedBy);
    const { verdict } = result;

    if (verdict.refuted) {
      refuted.push({ ...finding, verdict });
      continue;
    }

    survivors.push({
      ...finding,
      severity: verdict.corrected_severity ?? finding.severity,
      confidence:
        verdict.corrected_confidence === null
          ? finding.confidence
          : clampConfidence(verdict.corrected_confidence),
      verdict,
    });
  }

  return { survivors, refuted, usage, servedBy, errors, unchecked };
}
