import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { SkippedFile } from "../context/filters.js";
import { parseFile, type ParsedFile } from "../github/diff.js";
import type { PullRequestInfo } from "../github/pr.js";
import type { ReviewSource } from "../review/source.js";
import { gitIn, repositoryRoot, type Git } from "./git.js";

/**
 * Reviews work that is not on GitHub yet, by reading the checkout with git:
 *
 *   --staged       what `git commit` would record
 *   --base <ref>   everything since this branch left <ref>, uncommitted work included
 *   neither        uncommitted work if there is any, else the branch against the
 *                  default branch
 */
export interface LocalOptions {
  cwd: string;
  staged?: boolean;
  base?: string;
  /** For tests; the user's home folder otherwise. */
  home?: string;
}

const MAX_FILE_BYTES = 400_000;
/** git's name for "no files at all": what a first commit is compared with. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const NUL = String.fromCharCode(0);
/** More new files than this is a folder nobody meant to review. */
const MAX_UNTRACKED = 200;

/**
 * Files that usually hold secrets. On GitHub they are already public to the
 * reviewer; here they may have been left untracked on purpose.
 */
const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|credentials(\.json)?)$/i;

export function looksSecret(path: string): boolean {
  return SECRET_FILE.test(path);
}

interface Range {
  /** Commit (or the empty tree) the change is measured from. */
  from: string;
  staged: boolean;
  title: string;
}

async function tryGit(git: Git, ...args: string[]): Promise<string | null> {
  try {
    return (await git(...args)).trim();
  } catch {
    return null;
  }
}

async function commitOf(git: Git, ref: string): Promise<string | null> {
  return tryGit(git, "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`);
}

async function defaultBranch(git: Git): Promise<string | null> {
  const remoteHead = await tryGit(git, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  for (const ref of [remoteHead, "origin/main", "origin/master", "main", "master"]) {
    if (ref && (await commitOf(git, ref))) return ref;
  }
  return null;
}

async function branchRange(git: Git, base: string, branch: string): Promise<Range> {
  const commit = await commitOf(git, base);
  if (!commit) throw new Error(`"${base}" is not a branch or commit here.`);
  const from = await tryGit(git, "merge-base", commit, "HEAD");
  if (!from) throw new Error(`This branch shares no history with ${base}.`);
  return { from, staged: false, title: `Changes on ${branch} since ${base}` };
}

async function chooseRange(git: Git, opts: LocalOptions, head: string | null, branch: string): Promise<Range> {
  if (opts.staged && opts.base) throw new Error("Use either --staged or --base, not both.");
  const from = head ?? EMPTY_TREE;
  if (opts.staged) return { from, staged: true, title: `Staged changes on ${branch}` };
  if (opts.base) return branchRange(git, opts.base, branch);

  const dirty = (await git("status", "--porcelain", "-z")).length > 0;
  if (dirty || !head) return { from, staged: false, title: `Uncommitted changes on ${branch}` };

  const base = await defaultBranch(git);
  if (!base) throw new Error("Nothing is uncommitted. Say what to compare with: --base <branch>.");
  return branchRange(git, base, branch);
}

// ---- parsing git's output --------------------------------------------------

interface ChangedPath {
  status: string;
  path: string;
  previous?: string;
}

const STATUS: Record<string, string> = { A: "added", D: "removed", R: "renamed", C: "copied", M: "modified", T: "changed" };

/** `git diff --name-status -z`: status, then one path, or two for a rename or copy. */
export function parseNameStatus(raw: string): ChangedPath[] {
  const fields = raw.split(NUL);
  const out: ChangedPath[] = [];
  for (let i = 0; i < fields.length - 1; ) {
    const letter = fields[i]!.charAt(0);
    const renamed = letter === "R" || letter === "C";
    out.push({
      status: letter,
      path: fields[i + (renamed ? 2 : 1)] ?? "",
      ...(renamed ? { previous: fields[i + 1] } : {}),
    });
    i += renamed ? 3 : 2;
  }
  return out;
}

/** Split a whole diff into one patch per file. Content lines never start with "diff --git". */
export function splitPatches(raw: string): string[] {
  return raw
    .split(/^diff --git /m)
    .slice(1)
    .map((section) => {
      const hunks = section.search(/^@@ /m);
      return hunks === -1 ? "" : section.slice(hunks).replace(/\n$/, "");
    });
}

async function trackedChanges(git: Git, range: Range): Promise<ParsedFile[]> {
  // Spelled out, so a person's own git settings cannot change the format.
  const flags = [
    "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", "--find-renames", "--submodule=short", "--unified=3",
  ];
  const args = ["diff", ...flags, ...(range.staged ? ["--cached"] : [])];
  const [names, diff] = await Promise.all([git(...args, "--name-status", "-z", range.from, "--"), git(...args, range.from, "--")]);

  const changed = parseNameStatus(names);
  if (changed.some((c) => c.status === "U")) throw new Error("There are unresolved merge conflicts. Resolve them first.");
  const patches = splitPatches(diff);
  // A file that became a symlink (or back) is printed as a removal and an addition.
  const expected = changed.reduce((n, c) => n + (c.status === "T" ? 2 : 1), 0);
  if (patches.length !== expected) throw new Error("The files changed while they were being read. Run it again.");

  let next = 0;
  return changed.map((c) => {
    next += c.status === "T" ? 2 : 1;
    return parseFile({
      filename: c.path,
      status: STATUS[c.status] ?? "modified",
      patch: patches[next - 1] || undefined,
      previous_filename: c.previous,
    });
  });
}

/** A new file git does not track yet, as the diff that adding it would give. */
export function additionPatch(content: string): string | undefined {
  if (!content) return undefined;
  const lines = content.replace(/\n$/, "").split("\n");
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
}

// ---- the source ------------------------------------------------------------

/** Whether a path really lies in the checkout, once symlinks are followed. */
async function staysInside(root: string, full: string): Promise<boolean> {
  const inside = relative(await realpath(root), await realpath(full));
  // On Windows, a path on another drive stays absolute.
  return !isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`);
}

/** Text of a regular file inside the checkout; null for anything else. */
async function readWorkingFile(root: string, path: string): Promise<string | null> {
  try {
    const full = join(root, path);
    const info = await lstat(full);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    // A symlinked directory must not lead the review outside the checkout.
    if (!(await staysInside(root, full))) return null;
    const text = await readFile(full, "utf8");
    return text.includes(NUL) ? null : text;
  } catch {
    return null;
  }
}

async function readStagedFile(git: Git, path: string): Promise<string | null> {
  const text = await git("show", `:./${path}`).catch(() => null);
  return text === null || text.length > MAX_FILE_BYTES || text.includes(NUL) ? null : text;
}

async function describe(git: Git, range: Range, head: string | null): Promise<PullRequestInfo> {
  const log = head && range.from !== EMPTY_TREE ? await tryGit(git, "log", "--format=%s%n%b", "--max-count=50", `${range.from}..HEAD`) : "";
  const author = await tryGit(git, "config", "user.name");
  return {
    number: 0,
    title: range.title,
    body: log ?? "",
    baseSha: range.from,
    headSha: head ?? EMPTY_TREE,
    author: author || "you",
    url: "",
    isFork: false,
  };
}

export async function localSource(opts: LocalOptions): Promise<ReviewSource> {
  const root = await repositoryRoot(opts.cwd);
  if (!opts.staged && relative(root, opts.home ?? homedir()) === "") {
    // Some people keep their dotfiles this way. Every folder below then looks
    // like part of one repository, with their documents as "new files".
    throw new Error("Your home folder is itself a git repository, and this folder has none of its own. Run this inside a project, or use --staged.");
  }
  const git = gitIn(root);
  const head = await commitOf(git, "HEAD");
  const branch = (await tryGit(git, "symbolic-ref", "--quiet", "--short", "HEAD")) || "a detached commit";
  const range = await chooseRange(git, opts, head, branch);

  const tracked = await trackedChanges(git, range);
  const untrackedPaths = range.staged
    ? []
    : (await git("ls-files", "--others", "--exclude-standard", "-z")).split(NUL).filter(Boolean);

  if (untrackedPaths.length > MAX_UNTRACKED) {
    throw new Error(
      `${root} has ${untrackedPaths.length} files git does not know about. Add the ones you do not want reviewed to .gitignore, or use --staged.`,
    );
  }

  const readText = (path: string) => (range.staged ? readStagedFile(git, path) : readWorkingFile(root, path));
  const untracked = await Promise.all(
    untrackedPaths
      .filter((path) => !looksSecret(path))
      .map(async (path) => {
        const content = await readText(path);
        return parseFile({ filename: path, status: "added", patch: content === null ? undefined : additionPatch(content) });
      }),
  );

  const files = [...tracked.filter((f) => !looksSecret(f.path)), ...untracked];
  const excluded: SkippedFile[] = [...tracked.map((f) => f.path), ...untrackedPaths]
    .filter(looksSecret)
    .map((path) => ({ path, reason: "may hold secrets, so it was not sent" }));
  if (files.length === 0 && excluded.length === 0) throw new Error("Nothing to review: there are no changes.");

  return {
    pr: await describe(git, range, head),
    excluded,
    changedFiles: async () => files,
    readFile: readText,
    readConfig: readText,
    async listDirectory(path) {
      const full = join(root, path);
      if (!(await staysInside(root, full).catch(() => false))) return [];
      const entries = await readdir(full, { withFileTypes: true }).catch(() => []);
      return entries.filter((e) => e.isFile()).map((e) => (path ? `${path}/${e.name}` : e.name));
    },
  };
}
