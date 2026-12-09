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
  installationIds: number[];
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
      // that the user can access: exactly the authorization boundary needed.
      gh.paginate(gh.apps.listInstallationsForAuthenticatedUser, { per_page: 100 }),
    ]);
    return { userId: user.id, login: user.login, installationIds: installations.map((i) => i.id) };
  }
}
