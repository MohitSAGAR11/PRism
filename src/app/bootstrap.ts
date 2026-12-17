import { randomBytes } from "node:crypto";
import type { Hono } from "hono";
import { SecretBox } from "../account/crypto.js";
import { AccountService } from "../account/service.js";
import { MemoryAccountStore, MongoAccountStore, type AccountStore } from "../account/store.js";
import { settingsRoutes } from "../api/settings.js";
import { GitHubOAuth } from "../auth/oauth.js";
import { mountAuth } from "../auth/routes.js";
import { ConventionLearner, modelRuleExtractor } from "../conventions/learner.js";
import { MemoryConventionStore } from "../conventions/memory-store.js";
import { MongoConventionStore } from "../conventions/mongo-store.js";
import { LearningTriggers, startPublicSourceRefresh } from "../conventions/triggers.js";
import type { ConventionStore } from "../conventions/types.js";
import { MemoryLocks, MongoLocks, type LockManager } from "../db/locks.js";
import { connectMongo, type MongoHandle } from "../db/mongo.js";
import { GitHubApp } from "../github/app-auth.js";
import { createOctokit } from "../github/client.js";
import { checkModels } from "../llm/check.js";
import { createClient } from "../llm/client.js";
import { listModels } from "../llm/models.js";
import { run } from "../review/run.js";
import { SlidingWindowLimiter } from "../server/limits.js";
import { boundFetch } from "../util/abort.js";
import { createPublicFetch } from "../util/public-fetch.js";
import type { AppEnv } from "./env.js";
import { reviewPullRequest } from "./review-job.js";
import { ReviewQueue } from "./review-queue.js";
import { startResendingMissed } from "./redelivery.js";
import { createDispatcher, mountWebhook } from "./routes.js";

export interface AppMode {
  /** Register the App's routes on the main Hono app (before its /api 404). */
  mount(app: Hono): void;
  /** Where to install the App, or null when GitHub would not say. */
  installUrl: string | null;
  stop(): Promise<void>;
}

const INSTALL_URL_RETRY_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Log = (entry: Record<string, unknown>) => void;

/**
 * Builds every App-mode object once, in dependency order, and hands back a
 * `mount` function. This is the only file that knows about concrete classes;
 * everything else receives its collaborators through constructor arguments,
 * which is what makes it testable with fakes.
 */
export async function startAppMode(env: AppEnv, log: Log): Promise<AppMode> {
  const github = new GitHubApp(env.appId, env.privateKey);

  let mongo: MongoHandle | null = null;
  let store: ConventionStore;
  let accountStore: AccountStore;
  let locks: LockManager;
  if (env.mongoUrl) {
    mongo = await connectMongo(env.mongoUrl, env.mongoDb);
    store = new MongoConventionStore(mongo.db);
    accountStore = new MongoAccountStore(mongo.db);
    locks = new MongoLocks(mongo.db);
  } else {
    log({ msg: "warn", detail: "No MONGODB_URL: API keys and team rules are kept in memory and lost on restart." });
    store = new MemoryConventionStore();
    accountStore = new MemoryAccountStore();
    locks = new MemoryLocks();
  }

  // Without a database nothing outlives this process, so neither must the key.
  const box = new SecretBox(env.encryptionKey ?? randomBytes(32).toString("hex"));
  const accounts = new AccountService(accountStore, box, createPublicFetch());
  if (!env.publicUrl) {
    log({ msg: "warn", detail: "No PUBLIC_URL: comments asking for an API key will have no link." });
  }

  // Public sources are read without the App. A token raises GitHub's limit
  // from 60 to 5,000 requests an hour.
  const publicReader = createOctokit(env.publicToken ?? "", { quiet: true });

  const learner = new ConventionLearner({ store, locks, log });
  const triggers = new LearningTriggers({
    learner,
    github,
    store,
    publicReader,
    extractorFor: async (installationId) => {
      const account = await accounts.models(installationId);
      if (!account) return null;
      return modelRuleExtractor({
        client: createClient(account.provider),
        provider: account.provider,
        model: account.model,
        fallbackModels: [account.verifyModel],
      });
    },
    log,
  });

  const queue = new ReviewQueue(env.maxConcurrentReviews);
  const dailyLimit = new SlidingWindowLimiter(env.reviewsPerDay, DAY_MS);
  const dispatch = createDispatcher({
    queue,
    triggers,
    store,
    accounts,
    review: (task, signal) =>
      reviewPullRequest(
        {
          github,
          store,
          accounts,
          dailyLimit,
          appId: Number(env.appId),
          ...(env.publicUrl ? { publicUrl: env.publicUrl } : {}),
          createModelClient: (provider, s) => createClient(provider, { fetch: boundFetch(s, provider.fetch), maxRetries: 2 }),
          runReview: run,
          maxTeamRules: env.maxTeamRules,
          timeoutMs: env.reviewTimeoutMs,
          log,
        },
        task,
        signal,
      ),
  });

  const stopRefresh = startPublicSourceRefresh(triggers, log);
  const stopResending = startResendingMissed(github, log);

  // Without it the site cannot offer the install, so keep asking until GitHub answers.
  let installUrl: string | null = null;
  let installUrlRetry: NodeJS.Timeout | undefined;
  const readInstallUrl = async (): Promise<void> => {
    try {
      installUrl = await github.installUrl();
    } catch (err) {
      log({ msg: "warn", detail: `Could not read the App's name from GitHub: ${String(err)}` });
      installUrlRetry = setTimeout(() => void readInstallUrl(), INSTALL_URL_RETRY_MS);
      installUrlRetry.unref();
    }
  };
  await readInstallUrl();

  log({
    msg: "app.ready",
    appId: env.appId,
    storage: mongo ? "mongodb" : "memory",
    signIn: env.oauth !== null,
    installUrl,
  });

  return {
    get installUrl() {
      return installUrl;
    },
    mount(app) {

      mountWebhook(app, { secret: env.webhookSecret, dispatch, log });

      app.get("/api/app/health", (c) =>
        c.json({
          ok: true,
          storage: mongo ? "mongodb" : "memory",
          signIn: env.oauth !== null,
          reviews: { running: queue.runningCount, queued: queue.queuedCount },
        }),
      );

      if (env.oauth) {
        mountAuth(app, {
          oauth: new GitHubOAuth(env.oauth.clientId, env.oauth.clientSecret, env.oauth.redirectUri),
          sessionSecret: env.oauth.sessionSecret,
          log,
        });
        app.route(
          "/api/settings",
          settingsRoutes({
            github,
            store,
            triggers,
            publicReader,
            accounts,
            listModels,
            checkModels,
            reviewsPerDay: env.reviewsPerDay,
            sessionSecret: env.oauth.sessionSecret,
            log,
          }),
        );
      }
    },
    async stop() {
      stopRefresh();
      stopResending();
      clearTimeout(installUrlRetry);
      await mongo?.client.close();
    },
  };
}
