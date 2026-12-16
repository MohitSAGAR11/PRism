import { LruCache } from "../util/lru.js";
import type { OutputMode } from "./models.js";

/**
 * Request shapes for endpoints that are not OpenRouter.
 *
 * "OpenAI-compatible" hides real differences: newer OpenAI models refuse
 * `max_tokens` and a fixed `temperature`, many servers have no `json_schema`,
 * and nothing in their model list says so. So the first call asks for
 * everything, and each refusal (HTTP 400/422) removes the thing refused. What
 * worked is remembered, so later calls go straight through.
 */
export interface CompatShape {
  mode: OutputMode;
  tokenParam: "max_tokens" | "max_completion_tokens" | "none";
  sendTemperature: boolean;
}

const START: CompatShape = { mode: "json_schema", tokenParam: "max_tokens", sendTemperature: true };
/** Enough to reach the plainest request from the fullest one. */
export const MAX_ADAPTATIONS = 5;

const remembered = new LruCache<CompatShape>(500);
const keyOf = (baseUrl: string, model: string): string => `${baseUrl}\n${model}`;

export function compatShapeFor(baseUrl: string, model: string): CompatShape {
  return remembered.get(keyOf(baseUrl, model)) ?? START;
}

export function rememberShape(baseUrl: string, model: string, shape: CompatShape): void {
  remembered.set(keyOf(baseUrl, model), shape);
}

function weaker(mode: OutputMode): OutputMode | null {
  if (mode === "json_schema") return "json_object";
  if (mode === "json_object") return "prompt_only";
  return null;
}

/** The next shape to try after a refusal, or null when there is nothing left to remove. */
export function adaptShape(shape: CompatShape, status: number | undefined, message: string): CompatShape | null {
  if (status !== 400 && status !== 422) return null;
  // Not about the request's shape; a plainer request would fail the same way.
  if (/context.{0,10}(?:length|window)|maximum context|too long|too many (?:input )?tokens|api.?key/i.test(message)) return null;

  if (/max_(?:completion_)?tokens/i.test(message) && shape.tokenParam !== "none") {
    const wantsNewName = shape.tokenParam === "max_tokens" && /max_completion_tokens/i.test(message);
    return { ...shape, tokenParam: wantsNewName ? "max_completion_tokens" : "none" };
  }
  if (/temperature/i.test(message) && shape.sendTemperature) return { ...shape, sendTemperature: false };

  // Either it names response_format, or it names nothing; the output mode is
  // the likeliest cause in both cases.
  const mode = weaker(shape.mode);
  return mode ? { ...shape, mode } : null;
}
