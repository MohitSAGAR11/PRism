/**
 * Where model calls go: a base URL plus the key for it.
 *
 * Anything that speaks the OpenAI chat-completions protocol works. OpenRouter
 * gets a few extra request fields (routing, cost accounting, reasoning effort);
 * every other endpoint gets a plain request. See `complete.ts`.
 */
export interface ModelProvider {
  baseUrl: string;
  /** Empty for a local server that needs none. */
  apiKey: string;
  /** Set by the user when the endpoint does not report its context window. */
  contextLength?: number;
  /** The server passes a guarded fetch here for URLs that strangers typed in. */
  fetch?: typeof fetch;
}

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export function openRouter(apiKey: string): ModelProvider {
  return { baseUrl: OPENROUTER_BASE_URL, apiKey };
}

export function isOpenRouter(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === "openrouter.ai";
  } catch {
    return false;
  }
}

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  /** Where to create a key. */
  keyUrl: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "openrouter", name: "OpenRouter", baseUrl: OPENROUTER_BASE_URL, keyUrl: "https://openrouter.ai/keys" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys" },
  { id: "together", name: "Together", baseUrl: "https://api.together.xyz/v1", keyUrl: "https://api.together.ai/settings/api-keys" },
];

export type BaseUrlResult = { ok: true; value: string } | { ok: false; message: string };

const MAX_BASE_URL = 300;

/**
 * Clean up a typed base URL. People paste the full endpoint from a docs page,
 * so a trailing `/chat/completions` is removed. `allowHttp` is for local tools
 * (Ollama, LM Studio); the hosted server never sets it.
 */
export function normalizeBaseUrl(input: string, opts: { allowHttp?: boolean } = {}): BaseUrlResult {
  const raw = input.trim();
  if (!raw || raw.length > MAX_BASE_URL) return { ok: false, message: "Enter the API base URL, such as https://api.openai.com/v1." };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, message: "That is not a valid URL." };
  }
  if (url.protocol !== "https:" && !(opts.allowHttp && url.protocol === "http:")) {
    return { ok: false, message: "The base URL must start with https://." };
  }
  if (url.username || url.password) return { ok: false, message: "Put the key in the key field, not in the URL." };
  if (url.search || url.hash) return { ok: false, message: "The base URL cannot contain ? or #." };
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return { ok: true, value: url.origin + path };
}
