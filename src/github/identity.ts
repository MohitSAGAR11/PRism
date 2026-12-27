import type { GitHubClient } from "./client.js";

/** The parts of a comment that say who wrote it. */
export interface CommentAuthor {
  user?: { login?: string } | null;
  performed_via_github_app?: { id: number } | null;
}

export type Owns = (comment: CommentAuthor) => boolean;

/**
 * How to tell the running identity's own comments from anyone else's, or null
 * when it cannot be told. The App is known by its id. A token asks GitHub who it
 * is: unlike `GET /user`, this query also answers for the Action's bot token.
 */
export async function commentOwner(gh: GitHubClient, appId?: number): Promise<Owns | null> {
  if (appId !== undefined) return (c) => c.performed_via_github_app?.id === appId;
  try {
    const { viewer } = await gh.graphql<{ viewer: { login?: string } }>("query { viewer { login } }");
    const login = viewer.login;
    return login ? (c) => c.user?.login === login : null;
  } catch {
    // Anonymous, or not allowed to ask. The caller reviews everything.
    return null;
  }
}
