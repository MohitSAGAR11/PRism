import { z } from "zod";
import { createClient } from "./client.js";
import { completeStructured } from "./complete.js";
import { describeModelError } from "./errors.js";
import type { ModelProvider } from "./provider.js";

const Answer = z.object({ ok: z.boolean() }).strict();

const CHECK_TIMEOUT_MS = 60_000;
/** A reasoning model spends most of this thinking before it answers. */
const CHECK_MAX_TOKENS = 2_000;

export type CheckResult = { ok: true } | { ok: false; model: string; reason: string };

/**
 * Prove that a key, URL and models work before saving them, by asking each
 * model for a tiny structured answer: the same kind of call a review makes.
 * Costs a fraction of a cent.
 */
export async function checkModels(provider: ModelProvider, models: string[]): Promise<CheckResult> {
  const client = createClient(provider, { maxRetries: 0, timeout: CHECK_TIMEOUT_MS });
  for (const model of new Set(models)) {
    try {
      await completeStructured({
        client,
        provider,
        model,
        system: "You reply only with JSON.",
        user: 'Reply with {"ok": true}.',
        schema: Answer,
        schemaName: "check",
        maxTokens: CHECK_MAX_TOKENS,
      });
    } catch (err) {
      return { ok: false, model, reason: describeModelError(err instanceof Error ? err.message : String(err)) };
    }
  }
  return { ok: true };
}
