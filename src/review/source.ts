import type { GitHubClient, RepoRef } from "../github/client.js";
import type { SkippedFile } from "../context/filters.js";
import type { ParsedFile } from "../github/diff.js";
import { getFileContent, getPullRequest, listChangedFiles, type PullRequestInfo } from "../github/pr.js";

/**
 * What a review reads: a description of the change, its diff, and files around
 * it. One implementation reads a pull request from GitHub (below), the other a
 * local git checkout (`cli/local-source.ts`). The pipeline cannot tell them apart.
 */
export interface ReviewSource {
  pr: PullRequestInfo;
  changedFiles(): Promise<ParsedFile[]>;
  /** Files the source itself held back, shown next to the filtered ones. */
  excluded?: SkippedFile[];
  /** A file as it is after the change, or null when there is no usable text. */
  readFile(path: string): Promise<string | null>;
  /** `.github/ai-review.yml`, which may come from a more trusted revision. */
  readConfig(path: string): Promise<string | null>;
  /** Paths of the files directly inside a directory ("" is the root). */
  listDirectory(path: string): Promise<string[]>;
}

export interface PullRequestSourceOptions {
  /**
   * Take the review settings from the base branch instead of the pull request.
   * App mode and `pull_request_target` runs do: anyone can open a pull request against a public repository,
   * and its author must not choose how much of the installer's key it spends.
   */
  configFromBase?: boolean;
}

export async function pullRequestSource(
  gh: GitHubClient,
  ref: RepoRef,
  pull: number,
  opts: PullRequestSourceOptions = {},
): Promise<ReviewSource> {
  const pr = await getPullRequest(gh, ref, pull);
  return {
    pr,
    changedFiles: () => listChangedFiles(gh, ref, pull),
    readFile: (path) => getFileContent(gh, ref, path, pr.headSha),
    readConfig: (path) => getFileContent(gh, ref, path, opts.configFromBase ? pr.baseSha : pr.headSha),
    async listDirectory(path) {
      try {
        const { data } = await gh.repos.getContent({ ...ref, path, ref: pr.headSha });
        return Array.isArray(data) ? data.filter((e) => e.type === "file").map((e) => e.path) : [];
      } catch {
        // A missing directory just means there is nothing in it to read.
        return [];
      }
    },
  };
}
