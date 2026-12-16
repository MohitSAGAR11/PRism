import OpenAI from "openai";
import { isOpenRouter, type ModelProvider } from "./provider.js";

export interface ClientOverrides {
  /**
   * Custom fetch. The web server uses this to bind every model call to a
   * per-request AbortSignal, so a timed-out review actually stops spending.
   */
  fetch?: typeof fetch;
  maxRetries?: number;
  timeout?: number;
}

export function createClient(provider: ModelProvider, overrides: ClientOverrides = {}): OpenAI {
  const fetchImpl = overrides.fetch ?? provider.fetch;
  return new OpenAI({
    // The SDK refuses an empty key; local servers ignore whatever is sent.
    apiKey: provider.apiKey || "none",
    baseURL: provider.baseUrl,
    // Otherwise the SDK reads OPENAI_ORG_ID / OPENAI_PROJECT_ID from this
    // process and sends them along with somebody else's key.
    organization: null,
    project: null,
    // OpenRouter uses these purely for app attribution on its rankings page.
    ...(isOpenRouter(provider.baseUrl)
      ? {
          defaultHeaders: {
            "HTTP-Referer": "https://github.com/MohitSAGAR11/PRism",
            "X-OpenRouter-Title": "PRism",
          },
        }
      : {}),
    maxRetries: overrides.maxRetries ?? 3,
    timeout: overrides.timeout ?? 180_000,
    ...(fetchImpl ? { fetch: fetchImpl as never } : {}),
  });
}

/** Token/cost accounting as OpenRouter reports it. */
export interface Usage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /** USD, straight from OpenRouter -- no local price table to keep in sync. */
  cost: number;
  /** Set when some call came from a provider that does not report its price. */
  costUnknown?: true;
}

export const ZERO_USAGE: Usage = {
  promptTokens: 0,
  completionTokens: 0,
  cachedTokens: 0,
  cost: 0,
};

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    cost: a.cost + b.cost,
    ...(a.costUnknown || b.costUnknown ? { costUnknown: true as const } : {}),
  };
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

export function readUsage(raw: unknown, reportsCost = true): Usage {
  const u = (raw ?? {}) as RawUsage;
  return {
    promptTokens: u.prompt_tokens ?? 0,
    completionTokens: u.completion_tokens ?? 0,
    cachedTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
    cost: u.cost ?? 0,
    ...(!reportsCost && u.cost === undefined ? { costUnknown: true as const } : {}),
  };
}

export function formatUsage(u: Usage): string {
  const cached = u.cachedTokens > 0 ? ` (${u.cachedTokens.toLocaleString()} cached)` : "";
  return (
    `${u.promptTokens.toLocaleString()} in${cached} / ` +
    `${u.completionTokens.toLocaleString()} out${u.costUnknown ? "" : ` / $${u.cost.toFixed(4)}`}`
  );
}
