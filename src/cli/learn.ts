import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadAppEnv } from "../app/env.js";
import { ConventionLearner, modelRuleExtractor } from "../conventions/learner.js";
import { MemoryConventionStore } from "../conventions/memory-store.js";
import { MongoConventionStore } from "../conventions/mongo-store.js";
import { renderTeamRules } from "../conventions/rules.js";
import { installationScope, repositoryScope } from "../conventions/scopes.js";
import type { ConventionStore, TeamRule } from "../conventions/types.js";
import { MemoryLocks } from "../db/locks.js";
import { connectMongo, type MongoHandle } from "../db/mongo.js";
import { GitHubApp } from "../github/app-auth.js";
import { createOctokit, type GitHubClient } from "../github/client.js";
import { createClient } from "../llm/client.js";
import { configDir, writePrivateFile } from "./settings.js";

/**
 * Team conventions from merged pull requests, kept in one of two places:
 *
 *   this computer   the default. `review` picks the rules up from there.
 *   the server      with --server: the database (MONGODB_URL) and GitHub App
 *                   (GITHUB_APP_*) of a PRism server. For whoever runs one.
 */

const RULES_DIR = "rules";

interface LocalRules {
  repository: string;
  learnedAt: string;
  rules: TeamRule[];
}

function rulesFile(repository: string): string {
  return `${repository.toLowerCase().replace("/", "__")}.json`;
}

export function loadLocalRules(repository: string): LocalRules | null {
  const path = join(configDir(), RULES_DIR, rulesFile(repository));
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as LocalRules;
    return Array.isArray(parsed.rules) ? parsed : null;
  } catch {
    return null;
  }
}

export interface LearnOptions {
  repository: string;
  dryRun: boolean;
  server: boolean;
  /** GitHub token; empty reads public repositories anonymously. */
  token: string;
  say: (line: string) => void;
}

export interface LearnModel {
  provider: Parameters<typeof createClient>[0];
  model: string;
}

function splitName(repository: string): { owner: string; repo: string } {
  const [owner = "", repo = ""] = repository.split("/");
  return { owner, repo };
}

interface Target {
  scope: string;
  gh: GitHubClient;
  how: string;
}

/** With --server, the same scope the webhook uses, so reviews read what is learned here. */
async function resolveTarget(opts: LearnOptions): Promise<Target> {
  const ref = splitName(opts.repository);
  const app = opts.server ? loadAppEnv() : null;
  if (app) {
    const github = new GitHubApp(app.appId, app.privateKey);
    const installationId = await github.installationIdFor(ref.owner, ref.repo);
    if (installationId) {
      const gh = await github.installationClient(installationId);
      const { data } = await gh.repos.get(ref);
      return { scope: installationScope(installationId, data.full_name), gh, how: `installation ${installationId}` };
    }
  }
  const gh = createOctokit(opts.token, { quiet: true });
  const { data } = await gh.repos.get(ref);
  return { scope: repositoryScope(data.full_name), gh, how: "your GitHub access" };
}

async function openServerStore(): Promise<{ store: ConventionStore; mongo: MongoHandle }> {
  const url = process.env["MONGODB_URL"]?.trim();
  if (!url) throw new Error("--server needs MONGODB_URL.");
  const mongo = await connectMongo(url, process.env["MONGODB_DB"]?.trim() || "prism");
  return { store: new MongoConventionStore(mongo.db), mongo };
}

/** Returns the learned rules as text. */
export async function learn(opts: LearnOptions, model: LearnModel): Promise<string> {
  const target = await resolveTarget(opts);
  const useServer = opts.server && !opts.dryRun;
  const server = useServer ? await openServerStore() : null;
  try {
    opts.say(`Learning from the last merged pull requests in ${opts.repository}, using ${target.how}...`);
    const learner = new ConventionLearner({ store: server?.store ?? new MemoryConventionStore(), locks: new MemoryLocks() });
    const outcome = await learner.learnNow({
      scope: target.scope,
      ref: splitName(opts.repository),
      gh: target.gh,
      extractRules: modelRuleExtractor({ client: createClient(model.provider), provider: model.provider, model: model.model }),
    });
    if (outcome.status === "skipped") throw new Error(outcome.reason);

    if (!opts.dryRun && !server) {
      const saved: LocalRules = { repository: opts.repository, learnedAt: new Date().toISOString(), rules: outcome.rules };
      writePrivateFile(join(configDir(), RULES_DIR), rulesFile(opts.repository), JSON.stringify(saved, null, 2) + "\n");
    }
    opts.say(`${outcome.rules.length} rules ${opts.dryRun ? "found, not saved" : server ? "saved on the server" : "saved. `review` will use them"}.`);
    return renderTeamRules(outcome.rules);
  } finally {
    await server?.mongo.client.close();
  }
}

/** Returns the saved rules as text. */
export async function show(opts: LearnOptions): Promise<string> {
  if (!opts.server) {
    const local = loadLocalRules(opts.repository);
    if (!local) return `No rules saved for ${opts.repository}. Run \`prism-reviewer learn ${opts.repository}\`.`;
    return `Learned ${local.learnedAt}\n\n${renderTeamRules(local.rules)}`;
  }
  const target = await resolveTarget(opts);
  const { store, mongo } = await openServerStore();
  try {
    const state = await store.getLearned(target.scope);
    const rules = [...(await store.listCustom(target.scope)), ...state.rules];
    return `${target.scope} (learned ${state.learnedAt?.toISOString() ?? "never"})\n\n${renderTeamRules(rules) || "(no rules)"}`;
  } finally {
    await mongo.client.close();
  }
}
