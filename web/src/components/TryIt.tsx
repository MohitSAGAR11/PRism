import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ClientError, streamReview, type DemoConfig } from "../api";
import { looksLikePullUrl } from "../format";
import { useReveal } from "../hooks/use-reveal";
import { scrollBehavior } from "../motion";
import { IDLE, letterMap, reduce } from "../review-state";
import { Plate } from "./Plate";
import { Report } from "./Report";
import { ReviewForm } from "./ReviewForm";
import { Samples } from "./Samples";

function setShareableUrl(prUrl: string | null): void {
  const next = new URL(window.location.href);
  if (prUrl) next.searchParams.set("pr", prUrl);
  else next.searchParams.delete("pr");
  window.history.replaceState(null, "", next);
}

interface TryItProps {
  config: DemoConfig | null;
  /** Re-read the visitor's remaining reviews after a run. */
  onRunFinished: () => void;
}

/** The read-only demo: any public pull request, nothing written to GitHub. */
export function TryIt({ config, onRunFinished }: TryItProps) {
  const [state, dispatch] = useReducer(reduce, IDLE);
  const [apiKey, setApiKey] = useState("");
  const [keyOpen, setKeyOpen] = useState(false);
  const [url, setUrl] = useState("");
  const resultRef = useRef<HTMLDivElement | null>(null);
  const controller = useRef<AbortController | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const booted = useRef(false);

  useReveal([state.result, state.phase]);

  const run = useCallback(
    (target: string, sample = false) => {
      controller.current?.abort();
      const c = new AbortController();
      controller.current = c;
      dispatch({ type: "start", url: target, now: Date.now() });
      setShareableUrl(sample ? null : target);
      streamReview(target, apiKey.trim() || null, (event) => dispatch({ type: "event", event, now: Date.now() }), c.signal)
        .catch((err: unknown) => {
          if (c.signal.aborted) return;
          if (err instanceof ClientError) {
            dispatch({ type: "fail", code: err.code, message: err.message, retryAfterSec: err.retryAfterSec });
          } else {
            dispatch({ type: "fail", code: "internal", message: "Something went wrong in the page. Reload and try again." });
          }
        })
        .finally(() => {
          if (!c.signal.aborted) onRunFinished();
        });
    },
    [apiKey, onRunFinished],
  );

  /** Results open below the form, so take the visitor to them. */
  const runAndShow = useCallback(
    (next: string, sample = false) => {
      setUrl(sample ? "" : next);
      run(next, sample);
      window.requestAnimationFrame(() =>
        resultRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "start" }),
      );
    },
    [run],
  );

  // A shared link (?pr=…) opens straight on its review.
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const shared = new URLSearchParams(window.location.search).get("pr");
    if (shared && looksLikePullUrl(shared)) runAndShow(shared);
  }, [runAndShow]);

  const letters = useMemo(() => letterMap(state.candidates ?? []), [state.candidates]);
  const isSample = config?.samples.some((s) => s.url === state.url) ?? false;

  function selectFinding(id: string): void {
    const el = document.getElementById(`finding-${id}`);
    if (!el) return;
    const details = el.querySelector("details");
    if (details instanceof HTMLDetailsElement) details.open = true;
    el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    el.focus({ preventScroll: true });
  }

  function useOwnKey(): void {
    setKeyOpen(true);
    // The field mounts with this render; focusing it also scrolls to it.
    window.setTimeout(() => keyInputRef.current?.focus(), 0);
  }

  return (
    <section className="section try" id="try" aria-labelledby="try-title">
      <div className="wrap">
        <div className="try-head" data-reveal>
          <h2 id="try-title" className="section-title serif">
            Try it before you install it.
          </h2>
          <p>Paste any public pull request. The review appears here, and nothing is written to GitHub.</p>
          <ReviewForm
            config={config}
            running={state.phase === "running"}
            url={url}
            onUrlChange={setUrl}
            keyOpen={keyOpen}
            onKeyOpenChange={setKeyOpen}
            apiKey={apiKey}
            onApiKeyChange={setApiKey}
            onSubmit={(next) => runAndShow(next)}
            keyInputRef={keyInputRef}
          />
          <Samples
            samples={config?.samples ?? []}
            activeUrl={state.url}
            running={state.phase === "running"}
            onRun={(next) => runAndShow(next, true)}
          />
        </div>
        <div ref={resultRef} className="try-result">
          {state.phase !== "idle" && (
            <Plate
              state={state}
              letters={letters}
              isSample={isSample}
              onSelect={selectFinding}
              onRetry={() => run(state.url, isSample)}
              onUseOwnKey={useOwnKey}
            />
          )}
          {state.result && <Report result={state.result} letters={letters} cached={state.cached} />}
        </div>
      </div>
    </section>
  );
}
