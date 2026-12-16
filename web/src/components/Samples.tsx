import type { SampleInfo } from "../../../src/server/types";

interface SamplesProps {
  samples: SampleInfo[];
  activeUrl: string;
  running: boolean;
  onRun: (url: string) => void;
}

const STATE_LABEL = { showing: "Showing", instant: "Instant", live: "Live run" } as const;

export function Samples({ samples, activeUrl, running, onRun }: SamplesProps) {
  if (samples.length === 0) return null;
  return (
    <div className="samples">
      <p className="samples-title" id="samples-title">
        Or open a real review
      </p>
      <ul className="samples-list" aria-labelledby="samples-title">
        {samples.map((s) => {
          const current = activeUrl === s.url;
          const state = current ? "showing" : s.cached ? "instant" : "live";
          return (
            <li key={s.url}>
              <button
                type="button"
                className="sample"
                data-state={state}
                aria-current={current || undefined}
                onClick={() => onRun(s.url)}
                disabled={running}
                title={s.blurb}
              >
                <span className="sample-ref mono">{s.label}</span>
                <span className="visually-hidden">: {s.blurb}.</span>
                <span className="sample-state">{STATE_LABEL[state]}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
