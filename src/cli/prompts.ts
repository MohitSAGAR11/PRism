import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/** Questions in the terminal. Everything goes to stderr, so stdout stays clean. */
export interface Prompter {
  ask(question: string, fallback?: string): Promise<string>;
  /** Nothing typed is shown. */
  askSecret(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
  say(line: string): void;
}

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

async function readLine(question: string, hidden: boolean): Promise<string> {
  if (hidden) process.stderr.write(question);
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stderr;
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const cancelled = new Promise<never>((_, reject) => rl.once("SIGINT", () => reject(new Error("cancelled"))));
  try {
    return (await Promise.race([rl.question(hidden ? "" : question), cancelled])).trim();
  } finally {
    rl.close();
    if (hidden) process.stderr.write("\n");
  }
}

export const terminalPrompter: Prompter = {
  async ask(question, fallback) {
    const answer = await readLine(fallback ? `${question} [${fallback}] ` : `${question} `, false);
    return answer || fallback || "";
  },
  askSecret: (question) => readLine(`${question} `, true),
  async confirm(question) {
    return /^y(es)?$/i.test(await readLine(`${question} [y/N] `, false));
  },
  say: (line) => void process.stderr.write(`${line}\n`),
};

const MAX_LISTED = 15;

/** Pick from a long list by typing part of a name, then a number. */
export async function pickModel(p: Prompter, title: string, ids: string[], suggested?: string): Promise<string> {
  let shown: string[] = [];
  for (;;) {
    const answer = await p.ask(title, suggested);
    if (!answer) continue;
    const numbered = /^\d+$/.test(answer) ? shown[Number(answer) - 1] : undefined;
    if (numbered) return numbered;
    // With no list to check against, whatever was typed is taken at its word.
    if (ids.length === 0 || ids.includes(answer)) return answer;

    const matches = ids.filter((id) => id.toLowerCase().includes(answer.toLowerCase()));
    shown = matches.slice(0, MAX_LISTED);
    if (shown.length === 0) {
      p.say(`  No model matches "${answer}".`);
      continue;
    }
    shown.forEach((id, i) => p.say(`  ${String(i + 1).padStart(2)}  ${id}`));
    if (matches.length > shown.length) p.say(`  ...and ${matches.length - shown.length} more. Type more of the name to narrow it.`);
    p.say("  Type a number to choose.");
  }
}
