import type { Severity } from "../config.js";
import { formatUsage } from "../llm/client.js";
import type { RunResult } from "../review/run.js";
import { meetsBar, rankFindings, type ReviewedFinding } from "../review/schema.js";

const COLOR: Record<Severity | "dim" | "bold" | "reset", string> = {
  critical: "\u001b[31;1m",
  high: "\u001b[31m",
  medium: "\u001b[33m",
  low: "\u001b[36m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  reset: "\u001b[0m",
};

/** Model text can hold anything, including codes that rewrite the terminal. */
export function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

function wrap(text: string, indent: string, width: number): string {
  return plain(text)
    .split("\n")
    .flatMap((paragraph) => {
      const lines: string[] = [];
      let line = "";
      for (const word of paragraph.split(" ")) {
        if (line && line.length + word.length + 1 > width - indent.length) {
          lines.push(line);
          line = word;
        } else line = line ? `${line} ${word}` : word;
      }
      return [...lines, line];
    })
    .map((l) => (l ? indent + l : ""))
    .join("\n");
}

export interface ReportOptions {
  color: boolean;
  width: number;
}

/** A review as text for the terminal, most severe finding first. */
export function formatReport(result: RunResult, opts: ReportOptions): string {
  const paint = (code: keyof typeof COLOR, text: string) => (opts.color ? COLOR[code] + text + COLOR.reset : text);
  const open = [...result.survivors.filter((f) => meetsBar(f, result.cfg)), ...result.carried.findings, ...(result.carried.notRechecked ?? [])];
  const findings = rankFindings(open);

  const blocks = findings.map((f: ReviewedFinding) => {
    const parts = [
      `${paint(f.severity, f.severity.toUpperCase())}  ${paint("bold", plain(f.title))}`,
      paint("dim", `${plain(f.file)}:${f.line}`),
      "",
      // A carried-over finding kept only its title and failure scenario.
      ...(f.body ? [wrap(f.body, "  ", opts.width), ""] : []),
      wrap(`Fails when: ${f.failure_scenario}`, "  ", opts.width),
    ];
    if (f.suggested_patch) {
      parts.push("", paint("dim", "  Suggested change:"), plain(f.suggested_patch).split("\n").map((l) => `    ${l}`).join("\n"));
    }
    return parts.join("\n");
  });

  const files = `${result.filesReviewed} file${result.filesReviewed === 1 ? "" : "s"}`;
  const outcome =
    result.filesReviewed === 0 && result.carried.paths.length === 0
      ? "No reviewable files in this change."
      : result.filesReviewed === 0 && findings.length === 0
        ? "Nothing changed since the last review."
        : findings.length === 0
        ? `No issues found in ${files}.`
        : `${findings.length} issue${findings.length === 1 ? "" : "s"} in ${files}.`;

  const notes = [
    ...(result.carried.paths.length > 0
      ? [`${result.carried.paths.length} unchanged since the last review, not reviewed again (--full for all)`]
      : []),
    ...(result.refuted.length > 0 ? [`${result.refuted.length} more raised, then refuted on a second look`] : []),
    ...result.failures.map((f) => `Not reviewed, the model call failed: ${f.paths.map(plain).join(", ")}`),
    ...result.skipped.map((s) => `Skipped ${plain(s.path)}: ${s.reason}`),
    ...(result.models.length > 0 ? [`${result.models.map(plain).join(", ")}  ${formatUsage(result.usage)}`] : []),
  ];
  return [...blocks, [paint("bold", outcome), ...notes.map((n) => paint("dim", n))].join("\n")].join("\n\n\n") + "\n";
}
