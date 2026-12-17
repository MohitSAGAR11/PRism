import type OpenAI from "openai";
import type { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { addUsage, readUsage, ZERO_USAGE, type Usage } from "./client.js";
import { adaptShape, compatShapeFor, MAX_ADAPTATIONS, rememberShape, type CompatShape } from "./compat.js";
import {
  getModelInfo,
  needsExplicitCacheControl,
  outputModeFor,
  supportsReasoningEffort,
  type OutputMode,
} from "./models.js";
import { isOpenRouter, type ModelProvider } from "./provider.js";

export interface CompleteOptions<T extends z.ZodTypeAny> {
  client: OpenAI;
  /** Where `client` points: decides the request shape and the model catalogue. */
  provider: ModelProvider;
  /** Primary model id, e.g. "z-ai/glm-5.3-flash". */
  model: string;
  /** Tried in order if the primary is down or rate-limited. OpenRouter only. */
  fallbackModels?: string[];
  /** Stable prefix: review instructions + repo conventions. Cache-friendly. */
  system: string;
  /** Volatile payload: the diff and file bodies for this request. */
  user: string;
  schema: T;
  schemaName: string;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}

export interface CompleteResult<T> {
  value: T;
  usage: Usage;
  /** Which model actually served the request -- may be a fallback. */
  servedBy: string;
}

export class SchemaViolationError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
    this.name = "SchemaViolationError";
  }
}

/**
 * Some providers wrap JSON in a markdown fence even when asked for
 * `json_schema` output. Cheaper to tolerate than to fight.
 */
function stripFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

type SystemContent = string | Array<Record<string, unknown>>;

function buildSystemContent(model: string, system: string): SystemContent {
  if (!needsExplicitCacheControl(model)) return system;
  // Anthropic/Qwen/standard-Gemini only cache what is explicitly marked.
  return [{ type: "text", text: system, cache_control: { type: "ephemeral", ttl: "1h" } }];
}

const MODE_RANK: Record<OutputMode, number> = {
  prompt_only: 0,
  json_object: 1,
  json_schema: 2,
};

export interface RequestShape {
  mode: OutputMode;
  sendReasoningEffort: boolean;
}

/**
 * Decide how to ask, across every model that could serve this request.
 *
 * `provider.require_parameters` restricts routing to endpoints supporting
 * *every* parameter in the request, so a parameter the fallback cannot honour
 * does not degrade the fallback -- it removes it. Taking the weakest mode across
 * the whole candidate list keeps the fallback array actually usable, which is
 * the entire reason it exists.
 */
export async function resolveRequestShape(
  provider: ModelProvider,
  model: string,
  fallbackModels: string[] = [],
): Promise<RequestShape> {
  const candidates = [model, ...fallbackModels];
  const infos = await Promise.all(candidates.map((m) => getModelInfo(provider, m)));

  let mode: OutputMode = "json_schema";
  let sendReasoningEffort = true;
  for (const info of infos) {
    const candidateMode = outputModeFor(info);
    if (MODE_RANK[candidateMode] < MODE_RANK[mode]) mode = candidateMode;
    if (!supportsReasoningEffort(info)) sendReasoningEffort = false;
  }

  return { mode, sendReasoningEffort };
}

/**
 * The schema, for endpoints that cannot take it in the request.
 *
 * This goes in the *user* message, never the system prompt: the system prompt is
 * the cacheable prefix and has to stay byte-identical across every request in a
 * run, and the find and verify passes use different schemas.
 */
export function schemaInstruction(schemaName: string, inner: unknown): string {
  return [
    "",
    "---",
    "",
    `Reply with a single JSON object matching this JSON Schema (named "${schemaName}"):`,
    "",
    JSON.stringify(inner, null, 2),
    "",
    "Output only that JSON object. No prose before or after it, no markdown fence.",
  ].join("\n");
}

interface Ask {
  inner: unknown;
  /** Follow-up turns after an answer that did not match the schema. */
  corrections: Array<Record<string, unknown>>;
}

type Send = (ask: Ask) => Promise<OpenAI.ChatCompletion>;

function responseFormat(mode: OutputMode, schemaName: string, inner: unknown): Record<string, unknown> {
  if (mode === "json_schema") {
    return { response_format: { type: "json_schema", json_schema: { name: schemaName, strict: true, schema: inner } } };
  }
  return mode === "json_object" ? { response_format: { type: "json_object" } } : {};
}

function userContent(opts: CompleteOptions<z.ZodTypeAny>, mode: OutputMode, inner: unknown): string {
  return mode === "json_schema" ? opts.user : opts.user + schemaInstruction(opts.schemaName, inner);
}

async function create(client: OpenAI, request: Record<string, unknown>): Promise<OpenAI.ChatCompletion> {
  return (await client.chat.completions.create(
    request as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
  )) as OpenAI.ChatCompletion;
}

const DEFAULT_MAX_TOKENS = 16_000;

/** OpenRouter: the catalogue says what each endpoint accepts, so ask once, correctly. */
async function openRouterSender(opts: CompleteOptions<z.ZodTypeAny>): Promise<Send> {
  const fallbacks = [...new Set(opts.fallbackModels)].filter((m) => m !== opts.model);
  const shape = await resolveRequestShape(opts.provider, opts.model, fallbacks);
  return ({ inner, corrections }) =>
    create(opts.client, {
      model: opts.model,
      messages: [
        { role: "system", content: buildSystemContent(opts.model, opts.system) },
        { role: "user", content: userContent(opts, shape.mode, inner) },
        ...corrections,
      ],
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: 0,
      usage: { include: true },
      ...responseFormat(shape.mode, opts.schemaName, inner),
      // Only meaningful when the request actually asks for something optional --
      // with nothing to require, it would only narrow routing for no gain.
      ...(shape.mode !== "prompt_only" ? { provider: { require_parameters: true } } : {}),
      ...(fallbacks.length > 0 ? { models: [opts.model, ...fallbacks] } : {}),
      ...(opts.effort && shape.sendReasoningEffort ? { reasoning: { effort: opts.effort } } : {}),
    });
}

/** Anything else: standard fields only, dropping whatever the endpoint refuses. */
function compatSender(opts: CompleteOptions<z.ZodTypeAny>): Send {
  const request = (shape: CompatShape, { inner, corrections }: Ask): Record<string, unknown> => ({
    model: opts.model,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: userContent(opts, shape.mode, inner) },
      ...corrections,
    ],
    ...(shape.tokenParam === "none" ? {} : { [shape.tokenParam]: opts.maxTokens ?? DEFAULT_MAX_TOKENS }),
    ...(shape.sendTemperature ? { temperature: 0 } : {}),
    ...responseFormat(shape.mode, opts.schemaName, inner),
  });

  return async (ask) => {
    let shape = compatShapeFor(opts.provider.baseUrl, opts.model);
    for (let adaptations = 0; ; adaptations += 1) {
      try {
        const res = await create(opts.client, request(shape, ask));
        rememberShape(opts.provider.baseUrl, opts.model, shape);
        return res;
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        const next = adaptShape(shape, status, err instanceof Error ? err.message : String(err));
        if (!next || adaptations >= MAX_ADAPTATIONS) throw err;
        shape = next;
      }
    }
  };
}

/**
 * One model call that must come back matching `schema`.
 *
 * Structured-output support differs per endpoint, so the schema travels in the
 * request where it can and in the prompt where it cannot. Either way the
 * response is re-validated with zod here, which is the only guarantee that
 * holds across every provider -- `strict` is enforced by some and treated as a
 * hint by others.
 */
export async function completeStructured<T extends z.ZodTypeAny>(
  opts: CompleteOptions<T>,
): Promise<CompleteResult<z.infer<T>>> {
  const jsonSchema = zodToJsonSchema(opts.schema, {
    name: opts.schemaName,
    target: "jsonSchema7",
    $refStrategy: "none",
  });
  // zodToJsonSchema nests the schema under definitions when given a name.
  const definitions = (jsonSchema as Record<string, any>).definitions ?? {};
  const inner = definitions[opts.schemaName] ?? jsonSchema;

  const reportsCost = isOpenRouter(opts.provider.baseUrl);
  const send = reportsCost ? await openRouterSender(opts) : compatSender(opts);

  let corrections: Ask["corrections"] = [];
  let usage = ZERO_USAGE;
  let lastRaw = "";
  let lastError: unknown;

  // Two attempts: the retry feeds the validation error back so the model can
  // correct its own shape rather than reproducing the same malformed output.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await send({ inner, corrections });
    usage = addUsage(usage, readUsage((res as unknown as { usage?: unknown }).usage, reportsCost));
    const servedBy = res.model ?? opts.model;
    lastRaw = res.choices?.[0]?.message?.content ?? "";

    if (!lastRaw.trim()) {
      lastError = new Error("empty response body");
    } else {
      try {
        return { value: opts.schema.parse(JSON.parse(stripFence(lastRaw))), usage, servedBy };
      } catch (err) {
        lastError = err;
      }
    }

    corrections = [
      { role: "assistant", content: lastRaw },
      {
        role: "user",
        content:
          `That response did not match the required schema (${String(lastError)}). ` +
          `Reply again with only the JSON object, matching the schema exactly. No prose, no markdown fence.`,
      },
    ];
  }

  throw new SchemaViolationError(
    `Model did not return schema-valid JSON after 2 attempts: ${String(lastError)}`,
    lastRaw.slice(0, 2000),
  );
}
