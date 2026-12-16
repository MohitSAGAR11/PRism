#!/usr/bin/env node
/**
 * Does a model make a trustworthy second pass?
 *
 * Pass 2 can fail in two directions: waving false alarms through, or dropping
 * real bugs. This gives it both, about fixtures/verifier/prices.ts: five claims
 * the code already guards against and two that are true. One small call each.
 *
 *   npm run check:verifier                      # the default verify model
 *   npm run check:verifier -- z-ai/glm-5.3:free # one or more others
 */
import { readFileSync } from "node:fs";
import { DEFAULT_CONFIG, type Category } from "../src/config.js";
import type { FileContext } from "../src/context/collect.js";
import { parseFile, renderHunksForPrompt } from "../src/github/diff.js";
import { createClient } from "../src/llm/client.js";
import { openRouter } from "../src/llm/provider.js";
import type { ReviewedFinding } from "../src/review/schema.js";
import { verify } from "../src/review/verify.js";
import { loadEnvFile } from "../src/util/env.js";

const PATH = "src/prices.ts";
const source = readFileSync(new URL("../fixtures/verifier/prices.ts", import.meta.url), "utf8").trimEnd();
const lines = source.split(/\r?\n/);

function claim(snippet: string, category: Category, title: string, body: string, failure: string): ReviewedFinding {
  const line = lines.findIndex((l) => l.includes(snippet)) + 1;
  if (line === 0) throw new Error(`"${snippet}" is not in the fixture`);
  return {
    file: PATH, line, category, severity: "high", confidence: 0.9, title, body,
    failure_scenario: failure, suggested_patch: null, fingerprint: title, defectKey: title,
  };
}

const FALSE_CLAIMS = [
  claim("sum / prices.length", "bug", "meanPrice divides by zero for an empty list", "For an empty list prices.length is 0, so this returns NaN.", "meanPrice([]) returns NaN."),
  claim("i < prices.length", "bug", "maxPrice reads past the end of the array", "The bound lets i reach prices.length, so prices[i] is undefined.", "maxPrice([1]) reads prices[1]."),
  claim("await fetch(", "bug", "fetchPrice ignores the HTTP status", "A 404 body is parsed and returned as a Price.", "A 404 resolves to an object without a value."),
  claim("Promise.all", "performance", "Prices are fetched one at a time", "Each request waits for the previous one.", "50 ids take 50 round trips in sequence."),
  claim("encodeURIComponent", "security", "The id is put in the URL without encoding", "An id containing a slash changes the request path.", "fetchPrice('a/../b') requests another path."),
];

const TRUE_CLAIMS = [
  claim("total / days", "bug", "perDay divides by zero", "days is not checked, so 0 gives Infinity.", "perDay(10, 0) returns Infinity."),
  claim("i <= names.length", "bug", "longest reads past the end of the array", "The bound is <=, so names[names.length] is read and is undefined.", "longest(['a']) throws on undefined.length."),
];

function fixtureContext(): FileContext {
  const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => "+" + l)].join("\n");
  const file = parseFile({ filename: PATH, status: "added", patch });
  const numberedContent = lines.map((l, i) => `${String(i + 1).padStart(5)}  ${l}`).join("\n");
  return { file, numberedContent, renderedDiff: renderHunksForPrompt(file), tokens: 0 };
}

async function check(apiKey: string, model: string): Promise<boolean> {
  const provider = openRouter(apiKey);
  const result = await verify({
    client: createClient(provider),
    provider,
    cfg: { ...DEFAULT_CONFIG, verifyModel: model },
    findings: [...FALSE_CLAIMS, ...TRUE_CLAIMS],
    contextsByPath: new Map([[PATH, fixtureContext()]]),
  });
  const refuted = new Map(result.refuted.map((f) => [f.title, f]));
  const row = (f: ReviewedFinding, ok: boolean, what: string): boolean => {
    console.log(`  ${ok ? "ok  " : "BAD "} ${what}  ${f.title}`);
    return ok;
  };

  console.log(`\n${model}`);
  for (const error of result.errors) console.log(`  call failed: ${error}`);
  const passed = [
    ...FALSE_CLAIMS.map((f) => row(f, refuted.has(f.title), "false alarm")),
    ...TRUE_CLAIMS.map((f) => row(f, !refuted.has(f.title), "real bug   ")),
  ];
  return passed.every(Boolean) && result.errors.length === 0;
}

async function main(): Promise<void> {
  loadEnvFile();
  const apiKey = process.env["OPENROUTER_API_KEY"];
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const models = process.argv.slice(2).length > 0 ? process.argv.slice(2) : [DEFAULT_CONFIG.verifyModel];
  let allGood = true;
  for (const model of models) allGood = (await check(apiKey, model)) && allGood;
  if (!allGood) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(`\nerror: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
