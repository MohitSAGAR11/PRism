import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isOpenRouter } from "../llm/provider.js";
import { repositoryRoot } from "./git.js";
import type { Prompter } from "./prompts.js";
import { isLocalUrl, type ResolvedProvider } from "./settings.js";

export const WORKFLOW_PATH = ".github/workflows/prism.yml";
export const SECRET_NAME = "PRISM_API_KEY";
const ACTION = "MohitSAGAR11/PRism@main";

/** The Action's workflow, with the provider and models already filled in. */
export function workflowFile(choice: { baseUrl?: string; model?: string; verifyModel?: string }): string {
  // JSON strings are valid YAML, so nothing in a value can break out of it. But
  // GitHub expands ${{ }} even inside quotes, and model names can come from a
  // provider's list: one named "${{ secrets.X }}" would be sent that secret.
  for (const value of [choice.baseUrl, choice.model, choice.verifyModel]) {
    if (value?.includes("${{")) throw new Error(`"${value}" cannot be used in a workflow.`);
  }
  const input = (name: string, value: string | undefined) => (value ? [`          ${name}: ${JSON.stringify(value)}`] : []);
  return (
    [
      "name: PRism review",
      "on:",
      "  # Runs with this repository's secrets even for pull requests from forks.",
      "  # Safe only because nothing from the pull request is checked out or run:",
      "  # do not add a checkout of its code here.",
      "  pull_request_target:",
      "    types: [opened, synchronize, reopened, ready_for_review]",
      "",
      "permissions:",
      "  contents: read",
      "  pull-requests: write",
      "",
      "concurrency:",
      "  group: prism-${{ github.event.pull_request.number }}",
      "  cancel-in-progress: true",
      "",
      "jobs:",
      "  review:",
      "    if: ${{ !github.event.pull_request.draft }}",
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - uses: ${ACTION}`,
      "        with:",
      `          api-key: \${{ secrets.${SECRET_NAME} }}`,
      ...input("base-url", choice.baseUrl && !isOpenRouter(choice.baseUrl) ? choice.baseUrl : undefined),
      ...input("model", choice.model),
      ...input("verify-model", choice.verifyModel),
    ].join("\n") + "\n"
  );
}

export interface SetupOptions {
  cwd: string;
  force: boolean;
  resolved: ResolvedProvider | null;
  prompter: Prompter;
  interactive: boolean;
  /** Stores a repository secret; `gh secret set` outside tests. */
  setSecret?: (cwd: string, name: string, value: string) => void;
}

function ghSecret(cwd: string, name: string, value: string): void {
  // On stdin, so the key never shows up in the process list.
  execFileSync("gh", ["secret", "set", name], { cwd, input: value, stdio: ["pipe", "ignore", "inherit"] });
}

/** Write the workflow into the current repository and, if asked, store the key as a secret. */
export async function setup(opts: SetupOptions): Promise<void> {
  const { prompter: p, resolved } = opts;
  if (resolved && isLocalUrl(resolved.provider.baseUrl)) {
    throw new Error("Your saved provider runs on this machine, which GitHub cannot reach. Pass --base-url with a public address.");
  }
  const root = await repositoryRoot(opts.cwd);
  const path = join(root, WORKFLOW_PATH);
  if (existsSync(path) && !opts.force) throw new Error(`${WORKFLOW_PATH} already exists. Use --force to replace it.`);

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    workflowFile({ baseUrl: resolved?.provider.baseUrl, model: resolved?.model, verifyModel: resolved?.verifyModel }),
  );
  p.say(`Wrote ${WORKFLOW_PATH}`);

  const key = resolved?.provider.apiKey;
  const store =
    key && opts.interactive && (await p.confirm(`Store your API key on GitHub as this repository's ${SECRET_NAME} secret?`));
  if (key && store) {
    try {
      (opts.setSecret ?? ghSecret)(root, SECRET_NAME, key);
      p.say(`Stored ${SECRET_NAME}. Commit the workflow and merge it to start reviews.`);
      return;
    } catch {
      p.say("GitHub's `gh` tool could not store it. Is it installed and signed in?");
    }
  }
  p.say(`Next: add your key as a secret with \`gh secret set ${SECRET_NAME}\`, then commit the workflow and merge it.`);
}
