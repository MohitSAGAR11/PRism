/** Who is signed in to the App-mode settings, if this deployment offers them. */
export type AuthState =
  | { status: "loading" }
  /** No sign-in on this server: it runs the public demo only. */
  | { status: "unavailable" }
  | { status: "signed-out" }
  | { status: "signed-in"; login: string; installationIds: number[] };

export const LOGIN_URL = "/api/auth/github/login";

/** Sign in, and land on this installation's settings afterwards. */
export function loginUrl(installationId: number | null): string {
  return installationId === null ? LOGIN_URL : `${LOGIN_URL}?installation_id=${installationId}`;
}

interface MeBody {
  data?: { login?: unknown; installationIds?: unknown };
}

export async function fetchAuth(signal?: AbortSignal): Promise<AuthState> {
  let res: Response;
  try {
    res = await fetch("/api/auth/me", { signal, headers: { accept: "application/json" } });
  } catch {
    return { status: "unavailable" };
  }
  if (res.status === 401) return { status: "signed-out" };
  if (!res.ok) return { status: "unavailable" };
  try {
    const body = (await res.json()) as MeBody;
    const login = typeof body.data?.login === "string" ? body.data.login : "";
    const ids = Array.isArray(body.data?.installationIds)
      ? body.data.installationIds.filter((n): n is number => typeof n === "number")
      : [];
    return login ? { status: "signed-in", login, installationIds: ids } : { status: "signed-out" };
  } catch {
    return { status: "unavailable" };
  }
}

/** Sign-out is a JSON POST: the server's CSRF guard refuses any other content type. */
export async function signOut(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
}
