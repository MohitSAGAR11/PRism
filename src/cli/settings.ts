import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isOpenRouter, normalizeBaseUrl, openRouter, type ModelProvider } from "../llm/provider.js";
import { isPublicAddress } from "../util/public-fetch.js";

/** The key and models saved by `init`, in one file only this user can read. */

const SavedSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string(),
  model: z.string().min(1),
  verifyModel: z.string().min(1),
  contextLength: z.number().int().positive().optional(),
});

export type SavedSettings = z.infer<typeof SavedSchema>;
type Env = Record<string, string | undefined>;

export function configDir(env: Env = process.env): string {
  if (env["PRISM_CONFIG_DIR"]) return env["PRISM_CONFIG_DIR"];
  if (process.platform === "win32" && env["APPDATA"]) return join(env["APPDATA"], "prism-reviewer");
  return join(env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "prism-reviewer");
}

export function settingsPath(env: Env = process.env): string {
  return join(configDir(env), "config.json");
}

/** Write a file that only its owner can read, replacing any old one in one step. */
export function writePrivateFile(dir: string, name: string, content: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
  return path;
}

export function loadSettings(env: Env = process.env): SavedSettings | null {
  const path = settingsPath(env);
  if (!existsSync(path)) return null;
  try {
    return SavedSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    throw new Error(`${path} could not be read. Run \`prism-reviewer init\` to write it again.`);
  }
}

export function saveSettings(settings: SavedSettings, env: Env = process.env): string {
  return writePrivateFile(configDir(env), "config.json", JSON.stringify(settings, null, 2) + "\n");
}

export function deleteSettings(env: Env = process.env): boolean {
  const path = settingsPath(env);
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

/** A private address, or a name that only resolves on this machine or network. */
export function isLocalUrl(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) === 4) return !isPublicAddress(host);
  // Only the plain local ranges: ::ffff:8.8.8.8 is a public host in disguise.
  if (isIP(host) === 6) return /^(?:::1$|f[cd]|fe[89ab])/i.test(host);
  return !host.includes(".") || host.endsWith(".local") || host.endsWith(".localhost");
}

/** Plain http is for servers on this machine or network; a key must not cross the internet in clear. */
export function parseBaseUrl(input: string): string {
  const url = normalizeBaseUrl(input, { allowHttp: true });
  if (!url.ok) throw new Error(url.message);
  if (url.value.startsWith("http://") && !isLocalUrl(url.value)) {
    throw new Error("Use https:// for a server that is not on your own network.");
  }
  return url.value;
}

export interface ProviderFlags {
  baseUrl?: string;
  model?: string;
  verifyModel?: string;
}

export interface ResolvedProvider {
  provider: ModelProvider;
  model?: string;
  verifyModel?: string;
}

/**
 * Flags, then PRISM_* variables, then saved settings, then OPENROUTER_API_KEY.
 *
 * A key only ever goes to the address it was given for: pointing --base-url
 * somewhere else does not take the saved key along.
 */
export function resolveProvider(flags: ProviderFlags, saved: SavedSettings | null, env: Env = process.env): ResolvedProvider {
  const requested = flags.baseUrl ?? (env["PRISM_BASE_URL"]?.trim() || undefined);
  const envKey = env["PRISM_API_KEY"]?.trim();
  const openRouterKey = env["OPENROUTER_API_KEY"]?.trim();
  const provider = pickProvider(requested ? parseBaseUrl(requested) : undefined, envKey, openRouterKey, saved);

  const same = saved?.baseUrl === provider.baseUrl ? saved : null;
  const chosen = flags.model ?? (env["PRISM_MODEL"]?.trim() || undefined);
  return {
    provider: { ...provider, ...(same?.contextLength ? { contextLength: same.contextLength } : {}) },
    model: chosen ?? same?.model,
    // Choosing another model without a verify model repoints both passes.
    verifyModel: flags.verifyModel ?? (env["PRISM_VERIFY_MODEL"]?.trim() || undefined) ?? (chosen ? undefined : same?.verifyModel),
  };
}

function pickProvider(
  baseUrl: string | undefined,
  envKey: string | undefined,
  openRouterKey: string | undefined,
  saved: SavedSettings | null,
): ModelProvider {
  if (baseUrl) {
    if (envKey) return { baseUrl, apiKey: envKey };
    if (saved?.baseUrl === baseUrl) return { baseUrl, apiKey: saved.apiKey };
    if (openRouterKey && isOpenRouter(baseUrl)) return { baseUrl, apiKey: openRouterKey };
    if (isLocalUrl(baseUrl)) return { baseUrl, apiKey: "" };
    throw new Error(`No API key for ${baseUrl}. Set PRISM_API_KEY, or run \`prism-reviewer init\`.`);
  }
  if (envKey) return saved ? { baseUrl: saved.baseUrl, apiKey: envKey } : openRouter(envKey);
  if (saved) return { baseUrl: saved.baseUrl, apiKey: saved.apiKey };
  if (openRouterKey) return openRouter(openRouterKey);
  throw new Error("No API key yet. Run `prism-reviewer init` to save one, or set OPENROUTER_API_KEY.");
}

export function maskKey(key: string): string {
  if (!key) return "(none)";
  return key.length < 16 ? "****" : `****${key.slice(-4)}`;
}
