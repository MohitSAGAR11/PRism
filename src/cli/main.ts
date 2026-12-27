import { parseArgs } from "node:util";
import { DEFAULT_CONFIG, SEVERITIES, type Config, type Severity } from "../config.js";
import { parseRepoName } from "../conventions/scopes.js";
import { renderTeamRules } from "../conventions/rules.js";
import { createOctokit } from "../github/client.js";
import { createClient } from "../llm/client.js";
import { describeModelError, ModelUnavailableError } from "../llm/errors.js";
import { listModels } from "../llm/models.js";
import { isOpenRouter } from "../llm/provider.js";
import { reviewSource, run, type ReviewOptions, type RunResult } from "../review/run.js";
import { parsePullUrl } from "../server/validate.js";
import { localGitHubToken } from "../util/github-token.js";
import { redactSecrets } from "../util/redact.js";
import { originRepo } from "./git.js";
import { init, initDeps } from "./init.js";
import { learn, loadLocalRules, show } from "./learn.js";
import { localSource } from "./local-source.js";
import { isInteractive, terminalPrompter } from "./prompts.js";
import { formatReport } from "./report.js";
import { deleteSettings, loadSettings, maskKey, resolveProvider, settingsPath, type ResolvedProvider } from "./settings.js";
import { setup } from "./setup.js";

const USAGE = `prism-reviewer - AI code review that checks its own findings

  prism-reviewer init                     save an API key and choose models
  prism-reviewer review                   review local changes
  prism-reviewer review <pull request>    owner/repo#123, a URL, or #123 in a checkout
  prism-reviewer setup                    add the GitHub Action to this repository
  prism-reviewer learn [owner/repo]       learn team conventions from merged pull requests
  prism-reviewer show [owner/repo]        print the learned conventions
  prism-reviewer models [text]            list the models your key can use
  prism-reviewer config [--delete]        show or delete what init saved

Local changes
  --staged               only what is staged
  --base <branch>        everything since this branch left <branch>
                         (default: uncommitted work, else the whole branch)

Review
  --post                 post to the pull request; without it nothing is written
  --full                 with --post: review files already reviewed on an earlier push too
  --severity <level>     low | medium | high | critical (default medium)
  --max-inline <n>       cap on inline comments
  --quiet                no progress output

Models, for any command
  --model <name>         model that finds issues
  --verify-model <name>  model that double-checks them
  --base-url <url>       any OpenAI-compatible API, such as http://localhost:11434/v1

Other
  --dry-run              learn: print the rules without saving them
  --force                setup: replace an existing workflow
  --server               learn, show: use a PRism server's database (MONGODB_URL)
  -h, --help

Environment (used before what init saved)
  PRISM_API_KEY, PRISM_BASE_URL, PRISM_MODEL, PRISM_VERIFY_MODEL
  OPENROUTER_API_KEY     used when nothing else is set
  GITHUB_TOKEN           otherwise your \`gh auth login\` is used
`;

const OPTIONS = {
  post: { type: "boolean", default: false },
  full: { type: "boolean", default: false },
  quiet: { type: "boolean", default: false },
  staged: { type: "boolean", default: false },
  base: { type: "string" },
  model: { type: "string" },
  "verify-model": { type: "string" },
  "base-url": { type: "string" },
  severity: { type: "string" },
  "max-inline": { type: "string" },
  "dry-run": { type: "boolean", default: false },
  force: { type: "boolean", default: false },
  server: { type: "boolean", default: false },
  delete: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

export function parseCommand(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [command = "", target, ...extra] = positionals;
  if (extra.length > 0) throw new Error(`unexpected "${extra.join(" ")}"`);
  return { command, target, flags: values };
}

type Flags = ReturnType<typeof parseCommand>["flags"];

const providerFlags = (flags: Flags) => ({
  baseUrl: flags["base-url"],
  model: flags.model,
  verifyModel: flags["verify-model"],
});

const say = (line: string): void => void process.stderr.write(`${line}\n`);

/** Anonymous access is enough to read public repositories, but not to post. */
function gitHubToken(required: boolean): string {
  try {
    return localGitHubToken();
  } catch (err) {
    if (required) throw err;
    return "";
  }
}

export async function parsePull(target: string, cwd = process.cwd()): Promise<{ owner: string; repo: string; pull: number }> {
  // "owner/repo#5", or "#5" / "5" for this checkout. A URL also ends in a
  // number, so the repository part must not contain another slash.
  const short = /^(?:([^/\s#:]+\/[^/\s#]+)#|#?)(\d+)$/.exec(target);
  if (short) {
    const name = short[1] ? parseRepoName(short[1]) : await originRepo(cwd);
    if (!name) throw new Error("Which repository? Use owner/repo#123.");
    const [owner = "", repo = ""] = name.split("/");
    return { owner, repo, pull: Number(short[2]) };
  }
  const url = parsePullUrl(target);
  if (url.ok) return url.value;
  throw new Error(`"${target}" is not a pull request. Use owner/repo#123 or its GitHub URL.`);
}

function reviewInputs(flags: Flags, resolved: ResolvedProvider): Partial<Config> {
  const severity = flags.severity;
  if (severity !== undefined && !(SEVERITIES as readonly string[]).includes(severity)) {
    throw new Error(`--severity must be one of ${SEVERITIES.join(", ")}`);
  }
  const maxInline = flags["max-inline"] === undefined ? undefined : Number(flags["max-inline"]);
  if (maxInline !== undefined && (!Number.isInteger(maxInline) || maxInline < 0)) {
    throw new Error("--max-inline must be a whole number");
  }
  return {
    ...(resolved.model ? { model: resolved.model } : {}),
    ...(resolved.verifyModel ? { verifyModel: resolved.verifyModel } : {}),
    ...(severity ? { severityThreshold: severity as Severity } : {}),
    ...(maxInline !== undefined ? { maxInlineComments: maxInline } : {}),
  };
}

async function review(target: string | undefined, flags: Flags): Promise<void> {
  const resolved = resolveProvider(providerFlags(flags), loadSettings());
  const local = flags.staged || flags.base !== undefined;
  if (target && local) throw new Error("--staged and --base are for local changes; leave out the pull request.");
  if (!target && flags.post) throw new Error("--post needs a pull request to post to.");

  const pull = target ? await parsePull(target) : null;
  const repository = pull ? `${pull.owner}/${pull.repo}` : await originRepo(process.cwd());
  const rules = repository ? loadLocalRules(repository) : null;
  const options: ReviewOptions = {
    client: createClient(resolved.provider),
    provider: resolved.provider,
    inputs: reviewInputs(flags, resolved),
    dryRun: !flags.post,
    full: flags.full,
    ...(rules ? { teamRules: renderTeamRules(rules.rules) } : {}),
    ...(flags.quiet ? {} : { log: (m: string) => say(`  ${m}`) }),
  };

  let result: RunResult;
  if (pull) {
    const gh = createOctokit(gitHubToken(flags.post), { quiet: true });
    result = await run({ ...options, gh, ref: { owner: pull.owner, repo: pull.repo }, pull: pull.pull });
  } else {
    const source = await localSource({ cwd: process.cwd(), staged: flags.staged, base: flags.base });
    result = await reviewSource(source, options);
  }

  const color = Boolean(process.stdout.isTTY) && !process.env["NO_COLOR"];
  const width = Math.min(process.stdout.columns ?? 100, 100);
  process.stdout.write(formatReport(result, { color, width }));
  if (pull) say(result.posted ? `Posted to ${result.pr.url}` : "Nothing was posted. Add --post to post this review.");
}

async function repositoryFrom(target: string | undefined): Promise<string> {
  const name = target ? parseRepoName(target) : await originRepo(process.cwd());
  if (!name) throw new Error(target ? `"${target}" is not a repository. Use owner/repo.` : "Which repository? Use owner/repo.");
  return name;
}

async function learnOrShow(command: "learn" | "show", target: string | undefined, flags: Flags): Promise<void> {
  const opts = {
    repository: await repositoryFrom(target),
    dryRun: flags["dry-run"],
    server: flags.server,
    token: gitHubToken(false),
    say,
  };
  if (command === "show") {
    process.stdout.write((await show(opts)) + "\n");
    return;
  }
  const { provider, model } = resolveProvider(providerFlags(flags), loadSettings());
  const chosen = model ?? (isOpenRouter(provider.baseUrl) ? DEFAULT_CONFIG.model : undefined);
  if (!chosen) throw new Error("Choose a model with --model.");
  process.stdout.write((await learn(opts, { provider, model: chosen })) + "\n");
}

async function models(filter: string | undefined, flags: Flags): Promise<void> {
  const { provider } = resolveProvider(providerFlags(flags), loadSettings());
  let found;
  try {
    found = await listModels(provider);
  } catch (err) {
    throw new Error(`Could not list the models: ${describeModelError(err instanceof Error ? err.message : String(err))}`);
  }
  const ids = found.map((m) => m.id).filter((id) => id.toLowerCase().includes((filter ?? "").toLowerCase()));
  if (ids.length === 0) throw new Error(`No model matches "${filter ?? ""}".`);
  process.stdout.write(ids.sort().join("\n") + "\n");
}

function config(flags: Flags): void {
  if (flags.delete) {
    say(deleteSettings() ? `Deleted ${settingsPath()}` : "Nothing was saved.");
    return;
  }
  const saved = loadSettings();
  if (!saved) return say("Nothing saved yet. Run `prism-reviewer init`.");
  process.stdout.write(
    [
      `File          ${settingsPath()}`,
      `API           ${saved.baseUrl}`,
      `Key           ${maskKey(saved.apiKey)}`,
      `Model         ${saved.model}`,
      `Verify model  ${saved.verifyModel}`,
    ].join("\n") + "\n",
  );
}

async function setupAction(flags: Flags): Promise<void> {
  // Without a key the workflow is still worth writing, with the defaults. A
  // wrong flag is not, so errors are only tolerated when none were given.
  const given = Object.values(providerFlags(flags)).some(Boolean);
  let resolved: ResolvedProvider | null = null;
  try {
    resolved = resolveProvider(providerFlags(flags), loadSettings());
  } catch (err) {
    if (given) throw err;
  }
  await setup({ cwd: process.cwd(), force: flags.force, resolved, prompter: terminalPrompter, interactive: isInteractive() });
}

export async function main(argv: string[]): Promise<void> {
  const { command, target, flags } = parseCommand(argv);
  if (flags.help || command === "" || command === "help") {
    process.stdout.write(USAGE);
    return;
  }
  switch (command) {
    case "init":
      await init(providerFlags(flags), { ...initDeps, prompter: terminalPrompter, interactive: isInteractive() });
      return;
    case "review":
      return review(target, flags);
    case "setup":
      return setupAction(flags);
    case "learn":
    case "show":
      return learnOrShow(command, target, flags);
    case "models":
      return models(target, flags);
    case "config":
      return config(flags);
    default:
      throw new Error(`unknown command "${command}". See prism-reviewer --help.`);
  }
}

/** The process entry point: errors become one line and a failing exit code. */
export async function start(): Promise<void> {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    const message =
      err instanceof ModelUnavailableError
        ? `The review did not run: ${describeModelError(err.detail)} (${err.detail})`
        : err instanceof Error
          ? err.message
          : String(err);
    say(`error: ${redactSecrets(message)}`);
    process.exitCode = 1;
  }
}
