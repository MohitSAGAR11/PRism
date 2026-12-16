import { createAppAuth } from "@octokit/auth-app";
import { createOctokit, type GitHubClient } from "./client.js";
import { deliveriesSince, redeliver, type WebhookDelivery } from "./deliveries.js";

/**
 * Everything that needs the GitHub App's identity.
 *
 * A GitHub App authenticates in two steps:
 *   1. It signs a short-lived JWT with its private key. That JWT can only call
 *      `/app/...` endpoints: "who installed me, and where?".
 *   2. It trades the JWT for an *installation access token*, scoped to the
 *      repositories one installation granted and expiring after an hour. That
 *      token does the real work: read the PR, post the review.
 *
 * `@octokit/auth-app` does both and caches installation tokens until shortly
 * before they expire, so calling `installationClient` per job is cheap.
 */

export interface InstalledRepo {
    /** GitHub's numeric repository id; stable across renames. */
    id: number;
    /** GitHub's canonical casing, e.g. "Octo-Org/Hello-World". */
    fullName: string;
    private: boolean;
}

export interface ClientOptions {
    /** Bind every request to this signal, e.g. a job's abort signal. */
    fetch?: typeof fetch;
}

/** The narrow surface the rest of the code depends on, so tests can fake it. */
export interface GitHubAppApi {
    installationClient(installationId: number, opts?: ClientOptions): Promise<GitHubClient>;
    installationRepos(installationId: number): Promise<InstalledRepo[]>;
    installationIdFor(owner: string, repo: string): Promise<number | null>;
    describeInstallation(installationId: number): Promise<InstallationInfo>;
}

export interface InstallationInfo {
    id: number;
    /** The user or organisation that installed the App. */
    account: string;
    accountType: string;
    /** "all" repositories, or only "selected" ones. */
    repositorySelection: string;
}

function statusOf(err: unknown): number | undefined {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === "number" ? s : undefined;
}

export class GitHubApp implements GitHubAppApi {
    private readonly auth: ReturnType<typeof createAppAuth>;

    constructor(appId: string, privateKey: string) {
        this.auth = createAppAuth({ appId, privateKey });
    }

    /** A client acting as the App itself. Only `/app/...` endpoints accept it. */
    async appClient(): Promise<GitHubClient> {
        const { token } = await this.auth({ type: "app" });
        return createOctokit(token, { quiet: true });
    }

    /** The page where anyone can install this App on their repositories. */
    async installUrl(): Promise<string> {
        const { data } = await (await this.appClient()).apps.getAuthenticated();
        if (!data) throw new Error("GitHub returned no App");
        return `${data.html_url}/installations/new`;
    }

    /** Webhooks GitHub sent this App, and whether each got through. */
    async deliveriesSince(since: Date): Promise<WebhookDelivery[]> {
        return deliveriesSince(await this.appClient(), since);
    }

    /** Have GitHub send one of them again. */
    async redeliver(id: string): Promise<void> {
        await redeliver(await this.appClient(), id);
    }

    /** A client acting as one installation: what reviews and learning use. */
    async installationClient(installationId: number, opts: ClientOptions = {}): Promise<GitHubClient> {
        const { token } = await this.auth({ type: "installation", installationId });
        return createOctokit(token, { quiet: true, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    }

    /** Every repository the installation was granted, with canonical names. */
    async installationRepos(installationId: number): Promise<InstalledRepo[]> {
        const gh = await this.installationClient(installationId);
        const repos = await gh.paginate(gh.apps.listReposAccessibleToInstallation, { per_page: 100 });
        return repos.map((r) => ({ id: r.id, fullName: r.full_name, private: r.private }));
    }

    /** The installation covering a repository, or null if the App is not installed there. */
    async installationIdFor(owner: string, repo: string): Promise<number | null> {
        const gh = await this.appClient();
        try {
            const { data } = await gh.apps.getRepoInstallation({ owner, repo });
            return data.id;
        } catch (err) {
            if (statusOf(err) === 404) return null;
            throw err;
        }
    }

    /** Who installed it, for the settings page's installation picker. */
    async describeInstallation(installationId: number): Promise<InstallationInfo> {
        const gh = await this.appClient();
        const { data } = await gh.apps.getInstallation({ installation_id: installationId });
        const account = data.account as { login?: string; slug?: string; type?: string } | null;
        return {
            id: data.id,
            account: account?.login ?? account?.slug ?? "unknown",
            accountType: account?.type ?? "Enterprise",
            repositorySelection: data.repository_selection,
        };
    }
}

/**
 * Canonical "owner/name" of a repository if it is public, else null.
 * Used to accept a public repository as a convention source.
 */
export async function publicRepoName(gh: GitHubClient, fullName: string): Promise<string | null> {
    const [owner, repo] = fullName.split("/");
    if (!owner || !repo) return null;
    try {
        const { data } = await gh.repos.get({ owner, repo });
        return data.private ? null : data.full_name;
    } catch (err) {
        if (statusOf(err) === 404) return null;
        throw err;
    }
}
