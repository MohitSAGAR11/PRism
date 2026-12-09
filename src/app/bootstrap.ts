import type { Hono } from "hono";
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
import { createClient } from "../llm/client.js";
import { run } from "../review/run.js";
import { boundFetch } from "../util/abort.js";
import type { AppEnv } from "./env.js";
import { reviewPullRequest } from "./review-job.js";
import { ReviewQueue } from "./review-queue.js";
import { createDispatcher, mountWebhook } from "./routes.js";

export interface AppMode {
  /** Register the App's routes on the main Hono app (before its /api 404). */
  mount(app: Hono): void;
  stop(): Promise<void>;
}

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
  let locks: LockManager;
  if (env.mongoUrl) {
    mongo = await connectMongo(env.mongoUrl, env.mongoDb);
    store = new MongoConventionStore(mongo.db);
    locks = new MongoLocks(mongo.db);
  } else {
    log({ msg: "warn", detail: "No MONGODB_URL: team rules are kept in memory and lost on restart." });
    store = new MemoryConventionStore();
    locks = new MemoryLocks();
  }

  // Public sources are read without the App. A token raises GitHub's limit
  // from 60 to 5,000 requests an hour.
  const publicReader = createOctokit(env.publicToken ?? "", { quiet: true });

  const learner = new ConventionLearner({
    store,
    locks,
    extractRules: modelRuleExtractor({
      client: createClient(env.openRouterKey),
      apiKey: env.openRouterKey,
      model: env.model,
    }),
    log,
  });
  const triggers = new LearningTriggers({ learner, github, store, publicReader, log });

  const queue = new ReviewQueue(env.maxConcurrentReviews);
  const dispatch = createDispatcher({
    queue,
    triggers,
    store,
    review: (task, signal) =>
      reviewPullRequest(
        {
          github,
          store,
          createModelClient: (s) => createClient(env.openRouterKey, { fetch: boundFetch(s), maxRetries: 2 }),
          runReview: run,
          openRouterKey: env.openRouterKey,
          model: env.model,
          verifyModel: env.verifyModel,
          maxTeamRules: env.maxTeamRules,
          timeoutMs: env.reviewTimeoutMs,
          log,
        },
        task,
        signal,
      ),
  });

  const stopRefresh = startPublicSourceRefresh(triggers, log);

  log({
    msg: "app.ready",
    appId: env.appId,
    storage: mongo ? "mongodb" : "memory",
    signIn: env.oauth !== null,
    model: env.model,
    verifyModel: env.verifyModel,
  });

  return {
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
          settingsRoutes({ github, store, triggers, publicReader, sessionSecret: env.oauth.sessionSecret, log }),
        );
      }
    },
    async stop() {
      stopRefresh();
      await mongo?.client.close();
    },
  };
}
