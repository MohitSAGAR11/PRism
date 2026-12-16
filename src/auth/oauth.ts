import { repoSetFingerprint } from "../account/access.js";
import { createOctokit } from "../github/client.js";

/**
 * GitHub sign-in for the settings API, using the GitHub App's own OAuth
 * credentials ("user-to-server" tokens). The token is used once, during the
 * callback, to learn who the user is and which installations of *this* App they
 * can access; then it is thrown away. It is never stored.
 */

export interface Identity {
  userId: number;
  login: string;
  /** Installations where the user can push to at least one repository. */
  installationIds: number[];
  /** GitHub ids of the repositories, in those installations, the user can push to. */
  repoIds: number[];
  /** Installation id to a fingerprint of the repositories in it the user administers. */
  adminOf: Record<string, string>;
}

/**
 * The session cookie must stay under the browser's 4 KB limit. A repository id
 * costs about 12 bytes there, so this leaves room for the rest.
 */
export const MAX_SESSION_REPOS = 180;

/** About 35 bytes each in the same cookie. */
const MAX_SESSION_ADMIN_CLAIMS = 15;

interface RepoPermissions {
  admin?: boolean;
  maintain?: boolean;
  push?: boolean;
}

/** Settings change how a repository is reviewed, so they need write access. */
export function canManage(permissions: RepoPermissions | undefined): boolean {
  return Boolean(permissions?.admin || permissions?.maintain || permissions?.push);
}

export interface OAuthClient {
  authorizeUrl(state: string): string;
  exchangeCode(code: string): Promise<string>;
  identify(userToken: string): Promise<Identity>;
}

export class GitHubOAuth implements OAuthClient {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly redirectUri?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authorizeUrl(state: string): string {
    const params = new URLSearchParams({ client_id: this.clientId, state });
    // Only needed when the App lists several callback URLs (e.g. production + a tunnel).
    if (this.redirectUri) params.set("redirect_uri", this.redirectUri);
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchangeCode(code: string): Promise<string> {
    const res = await this.fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        ...(this.redirectUri ? { redirect_uri: this.redirectUri } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !body.access_token) {
      throw new Error(`GitHub sign-in failed: ${body.error ?? `HTTP ${res.status}`}`);
    }
    return body.access_token;
  }

  async identify(userToken: string): Promise<Identity> {
    const gh = createOctokit(userToken, { quiet: true });
    const [{ data: user }, installations] = await Promise.all([
      gh.users.getAuthenticated(),
      // With a GitHub App user token, this lists only installations of this App
      // that the user can access at all, even read-only on one repository.
      gh.paginate(gh.apps.listInstallationsForAuthenticatedUser, { per_page: 100 }),
    ]);
    // Access to an installation is not access to every repository in it: an
    // org-wide installation is listed for any member who can read one repo.
    // Record exactly which repositories this user may manage.
    const perInstallation = await Promise.all(
      installations.map(async (i) => {
        const repos = await gh.paginate(gh.apps.listInstallationReposForAuthenticatedUser, {
          installation_id: i.id,
          per_page: 100,
        });
        return {
          id: i.id,
          repoIds: repos.filter((r) => canManage(r.permissions)).map((r) => r.id),
          adminIds: repos.filter((r) => r.permissions?.admin).map((r) => r.id),
        };
      }),
    );
    const manageable = perInstallation.filter((i) => i.repoIds.length > 0);
    return {
      userId: user.id,
      login: user.login,
      installationIds: manageable.map((i) => i.id),
      repoIds: manageable.flatMap((i) => i.repoIds).slice(0, MAX_SESSION_REPOS),
      adminOf: Object.fromEntries(
        manageable
          .filter((i) => i.adminIds.length > 0)
          .slice(0, MAX_SESSION_ADMIN_CLAIMS)
          .map((i) => [String(i.id), repoSetFingerprint(i.adminIds)]),
      ),
    };
  }
}
