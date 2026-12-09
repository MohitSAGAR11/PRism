#!/usr/bin/env node
import { loadAppEnv } from "./app/env.js";
import { ConventionLearner, modelRuleExtractor } from "./conventions/learner.js";
import { MemoryConventionStore } from "./conventions/memory-store.js";
import { MongoConventionStore } from "./conventions/mongo-store.js";
import { renderTeamRules } from "./conventions/rules.js";
import { installationScope, parseRepoName, repositoryScope } from "./conventions/scopes.js";
import type { ConventionStore } from "./conventions/types.js";
import { MemoryLocks } from "./db/locks.js";
import { connectMongo, type MongoHandle } from "./db/mongo.js";
import { GitHubApp } from "./github/app-auth.js";
import { createOctokit, type GitHubClient } from "./github/client.js";
import { createClient } from "./llm/client.js";
import { DEFAULT_CONFIG } from "./config.js";
import { loadEnvFile } from "./util/env.js";
import { localGitHubToken } from "./util/github-token.js";

const USAGE = `learn - team conventions from merged pull requests

  learn <owner/repo> [--dry-run]   learn now and store (or just print with --dry-run)
  show  <owner/repo>               print the stored rules

Storage and identity follow the server:
  App installed on the repo (GITHUB_APP_* set)  installation token, installation:<id>:<repo>
  otherwise                                     GITHUB_TOKEN / gh auth, repository:<repo>

Environment
  OPENROUTER_API_KEY   required for learn
  MONGODB_URL          required unless --dry-run
`;

interface Target {
  scope: string;
  gh: GitHubClient;
  how: string;
}

/** Same scope the webhook would use, so CLI-learned rules are the ones reviews read. */
async function resolveTarget(owner: string, repo: string): Promise<Target> {
  const app = loadAppEnv();
  if (app) {
    const github = new GitHubApp(app.appId, app.privateKey);
    const installationId = await github.installationIdFor(owner, repo);
    if (installationId) {
      const gh = await github.installationClient(installationId);
      const { data } = await gh.repos.get({ owner, repo });
      return { scope: installationScope(installationId, data.full_name), gh, how: `installation ${installationId}` };
    }
  }
  const gh = createOctokit(localGitHubToken(), { quiet: true });
  const { data } = await gh.repos.get({ owner, repo });
  return { scope: repositoryScope(data.full_name), gh, how: "personal token" };
}

async function openStore(dryRun: boolean): Promise<{ store: ConventionStore; mongo: MongoHandle | null }> {
  const url = process.env["MONGODB_URL"]?.trim();
  if (dryRun) return { store: new MemoryConventionStore(), mongo: null };
  if (!url) throw new Error("MONGODB_URL is not set (use --dry-run to learn without storing).");
  const mongo = await connectMongo(url, process.env["MONGODB_DB"]?.trim() || "prism");
  return { store: new MongoConventionStore(mongo.db), mongo };
}

async function main(): Promise<void> {
  loadEnvFile();
  const [command, name, ...flags] = process.argv.slice(2);
  if (!command || command === "-h" || command === "--help") {
    process.stdout.write(USAGE);
    return;
  }
  const repoName = parseRepoName(name);
  if (!repoName) throw new Error(`expected <owner/repo>, got "${name ?? ""}"`);
  const [owner = "", repo = ""] = repoName.split("/");
  const dryRun = flags.includes("--dry-run");

  const target = await resolveTarget(owner, repo);
  const { store, mongo } = await openStore(command === "learn" && dryRun);
  try {
    if (command === "show") {
      const state = await store.getLearned(target.scope);
      process.stdout.write(`${target.scope} (learned ${state.learnedAt?.toISOString() ?? "never"})\n\n`);
      process.stdout.write((renderTeamRules([...(await store.listCustom(target.scope)), ...state.rules]) || "(no rules)") + "\n");
      return;
    }
    if (command !== "learn") throw new Error(`unknown command "${command}"`);

    const apiKey = process.env["OPENROUTER_API_KEY"];
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
    const learner = new ConventionLearner({
      store,
      locks: new MemoryLocks(),
      extractRules: modelRuleExtractor({
        client: createClient(apiKey),
        apiKey,
        model: process.env["APP_MODEL"]?.trim() || DEFAULT_CONFIG.model,
      }),
    });
    process.stderr.write(`learning ${repoName} via ${target.how} -> ${target.scope}\n`);
    const outcome = await learner.learnNow({ scope: target.scope, ref: { owner, repo }, gh: target.gh });
    if (outcome.status === "skipped") throw new Error(outcome.reason);
    process.stdout.write(renderTeamRules(outcome.rules) + "\n");
    process.stderr.write(`${dryRun ? "dry run, not stored" : "stored"}: ${outcome.rules.length} rule(s)\n`);
  } finally {
    await mongo?.client.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
