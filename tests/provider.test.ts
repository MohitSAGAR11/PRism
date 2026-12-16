import type OpenAI from "openai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createClient, formatUsage } from "../src/llm/client.js";
import { adaptShape } from "../src/llm/compat.js";
import { completeStructured } from "../src/llm/complete.js";
import { describeModelError } from "../src/llm/errors.js";
import { getModelInfo, listModels, resetCatalogue } from "../src/llm/models.js";
import { isOpenRouter, normalizeBaseUrl, openRouter } from "../src/llm/provider.js";
import { redactSecrets } from "../src/util/redact.js";

describe("normalizeBaseUrl", () => {
  it.each([
    ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
    ["api.groq.com/openai/v1", "https://api.groq.com/openai/v1"],
    ["https://x.test/v1/chat/completions", "https://x.test/v1"],
    ["https://x.test:8443/", "https://x.test:8443"],
  ])("cleans up %s", (raw, value) => {
    expect(normalizeBaseUrl(raw)).toEqual({ ok: true, value });
  });

  it.each(["", "http://x.test/v1", "ftp://x.test", "https://user:pw@x.test", "https://x.test/v1?key=1", "https://"])("refuses %s", (raw) => {
    expect(normalizeBaseUrl(raw).ok).toBe(false);
  });

  it("allows http only when asked to", () => {
    expect(normalizeBaseUrl("http://localhost:11434/v1", { allowHttp: true }).ok).toBe(true);
  });

  it("recognises OpenRouter by host, not by substring", () => {
    expect(isOpenRouter("https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouter("https://openrouter.ai.evil.test/api/v1")).toBe(false);
  });
});

describe("model errors", () => {
  it.each([
    ["401 Incorrect API key provided: sk-ab****yz", /rejected the API key/],
    ["402 Insufficient credits", /out of credits/],
    ["404 model not found", /does not have that model/],
    ["429 slow down", /rate limiting/],
    ["429 Rate limit exceeded: free-models-per-day. Add 10 credits", /free model requests for today/],
    ["400 x/y is a decisions model and cannot be used with the chat/completions endpoint.", /cannot write a review/],
    ["503 upstream", /outage/],
    ["Connection error.", /could not be reached/],
    ["something at https://internal/secret", /^the model call failed\.$/],
  ])("explains %s", (raw, expected) => {
    expect(describeModelError(raw)).toMatch(expected);
  });

  it("redacts keys of every common shape", () => {
    const text = "sk-or-v1-abcdefgh12 sk-proj-abcdefgh123 gsk_abcdefgh123 AIzaSyA1234567890123456789012 Bearer abc.def-123";
    const clean = redactSecrets(text);
    for (const part of ["abcdefgh", "AIzaSy", "abc.def"]) expect(clean).not.toContain(part);
  });
});

// ---- the request for endpoints that are not OpenRouter ------------------------

const Schema = z.object({ ok: z.boolean() }).strict();
let host = 0;

function endpoint(refuse: (body: Record<string, unknown>) => string | null, reply = '{"ok":true}') {
  const sent: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (body: Record<string, unknown>) => {
    sent.push(body);
    const problem = refuse(body);
    if (problem) throw Object.assign(new Error(`400 ${problem}`), { status: 400 });
    return { model: "m", choices: [{ message: { content: reply } }], usage: { prompt_tokens: 5, completion_tokens: 2 } };
  });
  const client = { chat: { completions: { create } } } as unknown as OpenAI;
  host += 1; // what an endpoint accepts is remembered per URL
  const provider = { baseUrl: `https://host${host}.test/v1`, apiKey: "k" };
  const call = () => completeStructured({ client, provider, model: "m", system: "s", user: "u", schema: Schema, schemaName: "t", effort: "high" });
  return { sent, call };
}

describe("completeStructured on any OpenAI-compatible endpoint", () => {
  it("sends no OpenRouter-only fields and reports the cost as unknown", async () => {
    const { sent, call } = endpoint(() => null);
    const res = await call();
    expect(res.value).toEqual({ ok: true });
    expect(Object.keys(sent[0]!).sort()).toEqual(["max_tokens", "messages", "model", "response_format", "temperature"]);
    expect(formatUsage(res.usage)).not.toContain("$");
  });

  it("drops what the endpoint refuses, then remembers", async () => {
    const { sent, call } = endpoint((b) => {
      if ("max_tokens" in b) return "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.";
      if ("temperature" in b) return "'temperature' does not support 0 with this model.";
      const format = b["response_format"] as { type: string } | undefined;
      return format?.type === "json_schema" ? "response_format type is unavailable" : null;
    });
    await call();
    const last = sent.at(-1)!;
    expect(last).toMatchObject({ max_completion_tokens: 16_000, response_format: { type: "json_object" } });
    expect(last).not.toHaveProperty("temperature");
    // Without a schema in the request, the prompt has to carry it.
    expect(JSON.stringify(last["messages"])).toContain("JSON Schema");

    const before = sent.length;
    await call();
    expect(sent).toHaveLength(before + 1);
  });

  it("does not retry errors that are not about the request's shape", async () => {
    const { sent, call } = endpoint(() => "This model's maximum context length is 8192 tokens");
    await expect(call()).rejects.toThrow(/maximum context/);
    expect(sent).toHaveLength(1);
    const long = endpoint(() => "prompt is too long: 210000 tokens > 200000 maximum");
    await expect(long.call()).rejects.toThrow(/too long/);
    expect(long.sent).toHaveLength(1);
    expect(adaptShape({ mode: "json_schema", tokenParam: "max_tokens", sendTemperature: true }, 401, "no")).toBeNull();
  });

  it("gives up when even the plainest request is refused", async () => {
    const { sent, call } = endpoint(() => "no");
    await expect(call()).rejects.toThrow("400 no");
    expect(sent).toHaveLength(3); // json_schema, json_object, prompt only
  });
});

describe("model lists", () => {
  beforeEach(resetCatalogue);
  const answering = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("reads the wrapped, bare and differently named forms", async () => {
    const groq = answering({ data: [{ id: "a", context_window: 8_000 }, { id: 5 }] });
    expect(await listModels({ baseUrl: "https://g.test", apiKey: "k", fetch: groq as never })).toMatchObject([{ id: "a", contextLength: 8_000 }]);
    const together = answering([{ id: "b", context_length: 9_000 }]);
    expect(await listModels({ baseUrl: "https://t.test", apiKey: "k", fetch: together as never })).toMatchObject([{ id: "b", contextLength: 9_000 }]);
  });

  it("puts the status first in errors, so they can be explained", async () => {
    const bad = answering({}, 401);
    await expect(listModels({ baseUrl: "https://x.test", apiKey: "k", fetch: bad as never })).rejects.toThrow(/^401/);
  });

  it("does not share one key's list with another", async () => {
    const first = { baseUrl: "https://x.test", apiKey: "one", fetch: answering({ data: [{ id: "m", context_length: 5_000 }] }) as never };
    const second = { baseUrl: "https://x.test", apiKey: "two", fetch: answering({ data: [] }) as never };
    expect((await getModelInfo(first, "m")).contextLength).toBe(5_000);
    expect((await getModelInfo(second, "m")).contextLength).toBe(128_000);
    expect((await getModelInfo({ ...second, contextLength: 32_000 }, "m")).contextLength).toBe(32_000);
  });
});

describe("createClient", () => {
  it("does not send this machine's OpenAI organisation with someone else's key", async () => {
    vi.stubEnv("OPENAI_ORG_ID", "org-mine");
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    try {
      const client = createClient({ baseUrl: "https://x.test/v1", apiKey: "theirs", fetch: fetchImpl as never });
      await client.chat.completions.create({ model: "m", messages: [] });
      const headers = new Headers(fetchImpl.mock.calls[0]![1]!.headers);
      expect(headers.get("openai-organization")).toBeNull();
      expect(headers.get("http-referer")).toBeNull();
      expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://x.test/v1/chat/completions");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("identifies itself to OpenRouter only", () => {
    expect(createClient(openRouter("k")).baseURL).toBe("https://openrouter.ai/api/v1");
  });
});
