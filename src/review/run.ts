import type OpenAI from "openai";
import { parseFileConfig, resolveConfig, type Config, type FileConfig } from "../config.js";
import { buildFileContexts, groupFiles, shrinkContext, type FileContext } from "../context/collect.js";
import { collectConventions } from "../context/conventions.js";
import { partitionFiles, type SkippedFile } from "../context/filters.js";
import type { GitHubClient, RepoRef } from "../github/client.js";
import { collectPostedFingerprints, postReview } from "../github/comments.js";
import type { ParsedFile } from "../github/diff.js";
import type { PullRequestInfo } from "../github/pr.js";
import { addUsage, ZERO_USAGE, type Usage } from "../llm/client.js";
import { ModelUnavailableError } from "../llm/errors.js";
import { getModelInfo } from "../llm/models.js";
import { isOpenRouter, type ModelProvider } from "../llm/provider.js";
import { inputBudget } from "../util/tokens.js";
import { analyze } from "./analyze.js";
import { renderSummary, reportedKeys, splitFindings, type SplitResult } from "./render.js";
import { meetsBar, type ReviewedFinding } from "./schema.js";
import { renderRiskSection } from "./score.js";
import { pullRequestSource, type ReviewSource } from "./source.js";
import { verify } from "./verify.js";

export const CONFIG_PATH = ".github/ai-review.yml";

export interface ReviewOptions {
  client: OpenAI;
  provider: ModelProvider;
  /** Action inputs, layered over the repo config file. */
  inputs?: Partial<Config>;
  dryRun: boolean;
  log?: (message: string) => void;
  /**
   * Structured progress for callers that render it (the web demo streams these
   * over SSE). Purely observational: nothing here changes what the run does.
   */
  onEvent?: (event: RunEvent) => void;
  /**
   * Rendered team rules (learned + custom) from the database, appended to the
   * repository conventions. App mode and the CLI pass them; the Action and the
   * demo do not.
   */
  teamRules?: string;
}

export interface RunOptions extends ReviewOptions {
  gh: GitHubClient;
  ref: RepoRef;
  pull: number;
  /** See `PullRequestSourceOptions.configFromBase`. */
  configFromBase?: boolean;
}

/** Stage-by-stage progress, in the order a run emits it. */
export type RunEvent =
  | { type: "pr"; pr: PullRequestInfo }
  | { type: "files"; reviewable: number; skipped: number }
  | { type: "analyzing"; groups: number }
  | { type: "candidates"; findings: ReviewedFinding[] }
  | { type: "verdict"; finding: ReviewedFinding; refuted: boolean; reason: string }
  | { type: "verified"; survived: number; refuted: number };

export interface RunResult {
  pr: PullRequestInfo;
  cfg: Config;
  split: SplitResult;
  refuted: ReviewedFinding[];
  summary: string;
  usage: Usage;
  models: string[];
  filesReviewed: number;
  skipped: SkippedFile[];
  posted: boolean;
  /** Every pass-1 candidate, before verification touched it. */
  candidates: ReviewedFinding[];
  /** Candidates that survived pass 2, with any corrected severity/confidence. */
  survivors: ReviewedFinding[];
  /** Request groups whose pass-1 call failed outright. */
  failures: Array<{ paths: string[]; error: string }>;
  /** The files that were actually reviewed, with their parsed hunks. */
  files: ParsedFile[];
}

async function loadRepoConfig(source: ReviewSource, log: (m: string) => void): Promise<FileConfig> {
  const raw = await source.readConfig(CONFIG_PATH);
  if (!raw) return {};
  try {
    return parseFileConfig(raw);
  } catch (err) {
    // A malformed config should not take the review down with it.
    log(`ignoring ${CONFIG_PATH}: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}

/** Review a pull request on GitHub and, unless it is a dry run, post the result. */
export async function run(opts: RunOptions): Promise<RunResult> {
  const { gh, ref, pull } = opts;
  const source = await pullRequestSource(gh, ref, pull, { configFromBase: opts.configFromBase });
  const result = await reviewSource(source, opts, () => collectPostedFingerprints(gh, ref, pull));
  if (opts.dryRun || result.files.length === 0) return result;

  const outcome = await postReview({
    gh, ref, pull,
    headSha: result.pr.headSha,
    inline: result.split.inline,
    summary: result.summary,
  });
  opts.log?.(
    outcome.degraded
      ? "inline placement was rejected; posted everything in the summary"
      : `posted ${outcome.inlinePosted} inline comment(s)`,
  );
  return { ...result, posted: true };
}

/**
 * The two-pass review itself. Writes nothing. `postedBefore` supplies the
 * fingerprints of findings already reported on this change, if any.
 */
export async function reviewSource(
  source: ReviewSource,
  opts: ReviewOptions,
  postedBefore: () => Promise<Set<string>> = async () => new Set(),
): Promise<RunResult> {
  const log = opts.log ?? (() => {});
  const emit = opts.onEvent ?? (() => {});

  const { pr } = source;
  emit({ type: "pr", pr });
  log(`${pr.number > 0 ? `PR #${pr.number} ` : ""}"${pr.title}" by ${pr.author} at ${pr.headSha.slice(0, 7)}`);

  const fileConfig = await loadRepoConfig(source, log);
  if (!isOpenRouter(opts.provider.baseUrl) && !opts.inputs?.model && !fileConfig.model) {
    // The built-in defaults are OpenRouter slugs; no other endpoint has them.
    throw new Error("Choose a model: the built-in defaults only exist on OpenRouter.");
  }
  const cfg = resolveConfig(fileConfig, opts.inputs);
  log(`model=${cfg.model} verify=${cfg.verifyModel} effort=${cfg.effort}`);

  const allFiles = await source.changedFiles();
  const { review: reviewable, skipped } = partitionFiles(allFiles, cfg.pathsIgnore);
  skipped.push(...(source.excluded ?? []));

  let files = reviewable;
  if (files.length > cfg.maxFiles) {
    // Say what was dropped -- a silent cap reads as "reviewed everything".
    for (const f of files.slice(cfg.maxFiles)) {
      skipped.push({ path: f.path, reason: `over the ${cfg.maxFiles}-file cap` });
    }
    files = files.slice(0, cfg.maxFiles);
  }
  log(`${files.length} file(s) to review, ${skipped.length} skipped`);
  emit({ type: "files", reviewable: files.length, skipped: skipped.length });

  const filesByPath = new Map<string, ParsedFile>(files.map((f) => [f.path, f]));

  if (files.length === 0) {
    const split: SplitResult = { inline: [], summaryOnly: [], belowBar: [], duplicates: [] };
    const summary = renderSummary({
      split,
      refuted: [],
      skipped,
      failures: [],
      usage: ZERO_USAGE,
      models: [],
      headSha: pr.headSha,
      filesReviewed: 0,
      knownFingerprints: [],
      dryRun: opts.dryRun,
    });
    return {
      pr, cfg, split, refuted: [], summary,
      usage: ZERO_USAGE, models: [], filesReviewed: 0, skipped, posted: false,
      candidates: [], survivors: [], failures: [], files: [],
    };
  }

  const fileConventions = await collectConventions(source);
  const conventions = [fileConventions, opts.teamRules ?? ""].filter((s) => s.trim()).join("\n\n");
  const contexts = await buildFileContexts(source, files);

  const modelInfo = await getModelInfo(opts.provider, cfg.model);
  const budget = inputBudget(modelInfo.contextLength);
  log(`context window ${modelInfo.contextLength}, input budget ~${budget} tokens`);

  // A single file bigger than the whole budget loses its full-file context
  // rather than being dropped from the review.
  const sized = contexts.map((c) => (c.tokens > budget ? shrinkContext(c) : c));
  const groups = groupFiles(sized, budget);
  log(`${groups.length} request group(s)`);
  emit({ type: "analyzing", groups: groups.length });

  const contextsByPath = new Map<string, FileContext>(sized.map((c) => [c.file.path, c]));

  const found = await analyze({
    client: opts.client,
    provider: opts.provider,
    cfg,
    pr,
    groups,
    conventions,
    filesByPath,
    onProgress: log,
  });
  if (found.failures.length >= groups.length) {
    // Posting "no issues found" after nothing was read would be a lie.
    throw new ModelUnavailableError(found.failures[0]?.error ?? "unknown error");
  }
  log(`${found.findings.length} candidate finding(s)`);
  emit({ type: "candidates", findings: found.findings });

  const checked = await verify({
    client: opts.client,
    provider: opts.provider,
    cfg,
    findings: found.findings,
    contextsByPath,
    conventions,
    onProgress: log,
    onVerdict: (finding, refuted, reason) => emit({ type: "verdict", finding, refuted, reason }),
  });
  if (checked.errors.length > 0 && checked.errors.length === found.findings.length) {
    // Unchecked findings stay below the reporting bar, so this too would read
    // as a clean review. A wrong verify model is the usual cause.
    throw new ModelUnavailableError(`verify model ${cfg.verifyModel}: ${checked.errors[0]}`);
  }
  log(`${checked.survivors.length} survived verification, ${checked.refuted.length} refuted`);
  emit({ type: "verified", survived: checked.survivors.length, refuted: checked.refuted.length });

  const alreadyPosted = await postedBefore();
  const split = splitFindings({
    findings: checked.survivors,
    filesByPath,
    cfg,
    alreadyPosted,
  });

  const usage = addUsage(found.usage, checked.usage);
  const models = [...new Set([...found.servedBy, ...checked.servedBy])].sort();

  // The ledger must carry forward everything already known plus everything
  // reported now, or a summary-only finding reappears on the next push.
  const knownFingerprints = [
    ...alreadyPosted,
    ...checked.survivors
      .filter((f) => !split.belowBar.includes(f))
      .flatMap(reportedKeys),
  ];

  const summary = renderSummary({
    split,
    refuted: checked.refuted,
    skipped,
    failures: found.failures,
    usage,
    models,
    headSha: pr.headSha,
    filesReviewed: files.length,
    knownFingerprints,
    dryRun: opts.dryRun,
    risk: renderRiskSection(checked.survivors.filter((f) => meetsBar(f, cfg))),
  });

  return {
    pr, cfg, split,
    refuted: checked.refuted,
    summary, usage, models,
    filesReviewed: files.length,
    skipped, posted: false,
    candidates: found.findings,
    survivors: checked.survivors,
    failures: found.failures,
    files,
  };
}
