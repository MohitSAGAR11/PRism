import { DEFAULT_CONFIG } from "../config.js";
import { checkModels, type CheckResult } from "../llm/check.js";
import { describeModelError } from "../llm/errors.js";
import { listModels, type ModelInfo } from "../llm/models.js";
import { isOpenRouter, PROVIDER_PRESETS, type ModelProvider } from "../llm/provider.js";
import { pickModel, type Prompter } from "./prompts.js";
import { isLocalUrl, parseBaseUrl, saveSettings, type ProviderFlags, type SavedSettings } from "./settings.js";

export interface InitDeps {
  prompter: Prompter;
  /** False in scripts: everything must then come from flags and PRISM_API_KEY. */
  interactive: boolean;
  env: Record<string, string | undefined>;
  listModels: (provider: ModelProvider) => Promise<ModelInfo[]>;
  checkModels: (provider: ModelProvider, models: string[]) => Promise<CheckResult>;
}

export const initDeps = { env: process.env, listModels, checkModels };

async function chooseBaseUrl(deps: InitDeps, flags: ProviderFlags): Promise<string> {
  if (flags.baseUrl) return parseBaseUrl(flags.baseUrl);
  if (!deps.interactive) return PROVIDER_PRESETS[0]!.baseUrl;

  const { prompter: p } = deps;
  p.say("Where do your models run?");
  PROVIDER_PRESETS.forEach((preset, i) => p.say(`  ${i + 1}  ${preset.name}`));
  p.say(`  ${PROVIDER_PRESETS.length + 1}  Another OpenAI-compatible URL, such as http://localhost:11434/v1`);
  for (;;) {
    const answer = await p.ask("Number:", "1");
    const preset = PROVIDER_PRESETS[Number(answer) - 1];
    if (preset) {
      p.say(`Create a key at ${preset.keyUrl}`);
      return preset.baseUrl;
    }
    if (Number(answer) !== PROVIDER_PRESETS.length + 1) continue;
    try {
      return parseBaseUrl(await p.ask("Base URL:"));
    } catch (err) {
      p.say(`  ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function chooseKey(deps: InitDeps, baseUrl: string): Promise<string> {
  const fromEnv =
    deps.env["PRISM_API_KEY"]?.trim() || (isOpenRouter(baseUrl) ? deps.env["OPENROUTER_API_KEY"]?.trim() : undefined);
  const optional = isLocalUrl(baseUrl);
  if (!deps.interactive) {
    if (fromEnv || optional) return fromEnv ?? "";
    throw new Error("Set PRISM_API_KEY to run init without questions.");
  }
  for (;;) {
    const hint = fromEnv ? " (Enter to use the one in your environment)" : optional ? " (Enter for none)" : "";
    const key = (await deps.prompter.askSecret(`API key, not shown${hint}:`)) || fromEnv || "";
    if (key || optional) return key;
  }
}

/** Ask for a provider, key and models, prove they work, and save them. */
export async function init(flags: ProviderFlags, deps: InitDeps): Promise<string> {
  const { prompter: p } = deps;
  const baseUrl = await chooseBaseUrl(deps, flags);
  const provider: ModelProvider = { baseUrl, apiKey: await chooseKey(deps, baseUrl) };

  const defaults = isOpenRouter(baseUrl) ? DEFAULT_CONFIG : null;
  let model = flags.model ?? (deps.interactive ? undefined : defaults?.model);
  let verifyModel = flags.verifyModel ?? (deps.interactive ? undefined : (flags.model ?? defaults?.verifyModel));
  if (!model || !verifyModel) {
    if (!deps.interactive) throw new Error("Pass --model: this provider has no default.");
    const ids = await deps.listModels(provider).then(
      (models) => models.map((m) => m.id).sort(),
      (err: unknown) => {
        p.say(`Could not list the models (${describeModelError(String((err as Error).message))}) You can still type a name.`);
        return [];
      },
    );
    model ??= await pickModel(p, "Model that finds issues (type part of a name to search):", ids, defaults?.model);
    verifyModel ??= await pickModel(p, "Model that double-checks them, ideally a different one:", ids, defaults?.verifyModel ?? model);
  }

  p.say("Checking them with one small request each...");
  const check = await deps.checkModels(provider, [model, verifyModel]);
  if (!check.ok) throw new Error(`${check.model} did not work: ${check.reason} Nothing was saved.`);

  const settings: SavedSettings = { baseUrl, apiKey: provider.apiKey, model, verifyModel };
  const path = saveSettings(settings, deps.env);
  p.say(`They work. Saved to ${path}`);
  return path;
}
