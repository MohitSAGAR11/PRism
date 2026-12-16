import { useEffect, useState } from "react";
import { seconds, usd } from "../format";
import type { ReviewState } from "../review-state";
import LatticeLoader from "../vendor/LatticeLoader";
import { ErrorPanel } from "./ErrorPanel";
import { Spectrum } from "./Spectrum";

interface PlateProps {
  state: ReviewState;
  letters: Map<string, string>;
  isSample: boolean;
  onSelect: (id: string) => void;
  onRetry: () => void;
  onUseOwnKey: () => void;
}

function useElapsed(running: boolean, startedAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [running]);
  return running ? Math.max(0, now - startedAt) : 0;
}

interface Verdict {
  figure: string;
  caption: string;
}

function verdictFor(state: ReviewState): Verdict {
  const c = state.candidates;
  if (state.phase === "running") {
    if (!c) return { figure: "", caption: "Pass 1 is reading the diff and the files around it." };
    if (c.length === 0) return { figure: "0", caption: "candidates raised. Finishing up." };
    const done = c.filter((x) => x.status !== "pending").length;
    return { figure: `${done}/${c.length}`, caption: "verdicts in. Pass 2 is trying to refute each candidate." };
  }
  if (state.result) {
    const s = state.result.stats;
    if (s.candidates === 0) return { figure: "0", caption: "candidates. Nothing worth saying." };
    return {
      figure: `${s.survived} of ${s.candidates}`,
      caption: s.survived === 1 ? "candidate survived refutation." : "candidates survived refutation.",
    };
  }
  return { figure: "", caption: "" };
}

interface Tally {
  label: string;
  value: string;
  tone?: "copper";
}

function tallyFor(state: ReviewState, elapsed: number): Tally[] {
  const c = state.candidates ?? [];
  const known = state.candidates !== null;
  const r = state.result;
  return [
    { label: "Candidates", value: known ? String(c.length) : "–" },
    { label: "Refuted", value: known ? String(c.filter((x) => x.status === "refuted").length) : "–" },
    { label: "Survived", value: known ? String(c.filter((x) => x.status === "survived").length) : "–", tone: "copper" },
    r
      ? { label: state.cached ? "Cost, when it ran" : "Cost", value: usd(r.usage.cost) }
      : { label: "Elapsed", value: state.phase === "running" ? seconds(elapsed) : "–" },
  ];
}

interface Row {
  key: string;
  label: string;
  at: string;
}

/**
 * A cached review has no live stream to log, so replay what the recorded run
 * did from its result instead of showing an empty log.
 */
function recordedRows(state: ReviewState): Row[] | null {
  const r = state.result;
  if (!state.cached || !r) return null;
  const s = r.stats;
  const skipped = r.skipped.length ? `, ${r.skipped.length} skipped` : "";
  return [
    { key: "pr", label: `Fetched PR at ${r.pr.headSha.slice(0, 7)}`, at: "" },
    { key: "files", label: `${s.filesReviewed} ${s.filesReviewed === 1 ? "file" : "files"} reviewed${skipped}`, at: "" },
    { key: "candidates", label: `Pass 1 raised ${s.candidates} ${s.candidates === 1 ? "candidate" : "candidates"}`, at: "" },
    { key: "verifying", label: `Pass 2 refuted ${s.refuted}, ${s.survived} survived`, at: "" },
    { key: "done", label: "Recorded run, replayed from cache", at: seconds(s.durationMs) },
  ];
}

function refOf(url: string): string {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(url);
  return m ? `${m[1]}/${m[2]} #${m[3]}` : url;
}

function RunStatus({ state }: { state: ReviewState }) {
  const status = state.phase === "running" ? "working" : state.phase === "error" ? "error" : "done";
  const recorded = state.cached && state.result ? state.result.stats.durationMs / 1000 : undefined;
  return (
    <LatticeLoader
      key={state.startedAt}
      status={status}
      label="Reviewing"
      doneLabel={recorded !== undefined ? "Recorded in" : "Done in"}
      errorLabel="Stopped after"
      pattern="orbit"
      grid={3}
      shape="round"
      color="var(--bone)"
      doneColor="var(--copper)"
      errorColor="var(--bad)"
      cellSize={5}
      gap={2}
      fontSize={13}
      step={90}
      elapsed={recorded}
    />
  );
}

function RunLog({ state, running, elapsed }: { state: ReviewState; running: boolean; elapsed: number }) {
  const recorded = recordedRows(state);
  if (recorded) {
    return (
      <ol className="runlog-list">
        {recorded.map((row) => (
          <li key={row.key} data-key={row.key}>
            <span className="runlog-node" aria-hidden="true" />
            <span className="runlog-label">{row.label}</span>
            <span className="runlog-at mono num">{row.at}</span>
          </li>
        ))}
      </ol>
    );
  }
  if (state.stages.length === 0 && !running) return <p className="runlog-empty">No stages ran.</p>;
  return (
    <ol className="runlog-list">
      {state.stages.map((s) => (
        <li key={s.key} data-key={s.key}>
          <span className="runlog-node" aria-hidden="true" />
          <span className="runlog-label">{s.label}</span>
          <span className="runlog-at mono num">{seconds(s.at)}</span>
        </li>
      ))}
      {running && (
        <li className="runlog-live">
          <span className="runlog-node" aria-hidden="true" />
          <span className="runlog-label">
            <span className="runlog-pulse" aria-hidden="true" />
            <span className="visually-hidden">Working</span>
          </span>
          <span className="runlog-at mono num">{seconds(elapsed)}</span>
        </li>
      )}
    </ol>
  );
}

export function Plate({ state, letters, isSample, onSelect, onRetry, onUseOwnKey }: PlateProps) {
  const running = state.phase === "running";
  const elapsed = useElapsed(running, state.startedAt);
  const verdict = verdictFor(state);
  const scanning = running && state.candidates === null;
  const failed = state.phase === "error" && state.error !== null;
  const title = state.pr ? state.pr.title : running ? "Fetching the pull request" : "Not reviewed";

  if (state.phase === "idle") {
    return (
      <div className="run" data-reveal>
        <section className="plate plate-idle" aria-label="Review">
          <Spectrum candidates={null} letters={letters} scanning={false} />
          <p className="plate-hint">Paste a pull request or open a sample. Each candidate appears here as a line.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="run" data-reveal>
      <section className="plate" aria-label="Review" aria-busy={running}>
        <header className="plate-head">
          <p className="plate-ref">
            {isSample && <span className="tag">Sample</span>}
            {state.cached && !isSample && <span className="tag">Cached</span>}
            <span className="mono">{refOf(state.url)}</span>
            {state.pr && <span className="plate-sha mono">@{state.pr.headSha.slice(0, 7)}</span>}
          </p>
          <RunStatus state={state} />
        </header>
        <p className="plate-title">{title}</p>

        {failed && state.error ? (
          <ErrorPanel error={state.error} onRetry={onRetry} onUseOwnKey={onUseOwnKey} />
        ) : (
          <>
            <Spectrum candidates={state.candidates} letters={letters} scanning={scanning} onSelect={onSelect} />
            <p className="verdict" aria-live="polite">
              {verdict.figure && <span className="verdict-figure serif num">{verdict.figure}</span>}
              <span className="verdict-caption">{verdict.caption}</span>
            </p>
          </>
        )}
      </section>

      <section className="runlog" aria-label="Run log">
        <h3 className="runlog-title">Run log</h3>
        <RunLog state={state} running={running} elapsed={elapsed} />
      </section>

      {!failed && (
        <dl className="tally" aria-label="Counts">
          {tallyFor(state, elapsed).map((s) => (
            <div key={s.label} className="tally-cell" data-tone={s.tone}>
              <dt>{s.label}</dt>
              <dd className="serif num">{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
