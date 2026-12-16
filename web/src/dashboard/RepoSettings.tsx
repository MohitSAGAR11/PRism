import { useCallback, useEffect, useState, type ReactNode } from "react";
import LatticeLoader from "../vendor/LatticeLoader";
import { settingsApi, type NewRule, type RepoSettings, type TeamRule } from "./api";
import { RuleForm } from "./RuleForm";
import { RuleRow } from "./RuleRow";
import { Sources } from "./Sources";

interface RepoSettingsProps {
  installationId: number;
  repo: string;
  /** Turns an error into its message; also notices an expired session. */
  onApiError: (err: unknown) => string;
}

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function learningLine(learning: RepoSettings["learning"]): string {
  const { learnedAt, attemptedAt, sampledPulls } = learning;
  if (attemptedAt && (!learnedAt || attemptedAt > learnedAt)) {
    return `The last learning attempt, on ${DATE.format(new Date(attemptedAt))}, saved no rules.`;
  }
  if (!learnedAt) return "Not learned yet. Learn now reads the last ten merged pull requests.";
  const n = sampledPulls.length;
  return `Learned from ${n} merged pull ${n === 1 ? "request" : "requests"} on ${DATE.format(new Date(learnedAt))}.`;
}

type LearnState =
  | { phase: "idle" }
  | { phase: "working"; key: number }
  | { phase: "done" | "error"; key: number; message: string };

function LearnNow({ onLearn }: { onLearn: () => Promise<string> }) {
  const [state, setState] = useState<LearnState>({ phase: "idle" });

  async function run(): Promise<void> {
    const key = Date.now();
    setState({ phase: "working", key });
    try {
      setState({ phase: "done", key, message: await onLearn() });
    } catch (err) {
      setState({ phase: "error", key, message: err instanceof Error ? err.message : "Learning failed." });
    }
  }

  const working = state.phase === "working";
  return (
    <div className="learn">
      <button type="button" className="btn btn-ghost" disabled={working} onClick={() => void run()}>
        {state.phase === "idle" ? "Learn now" : "Learn again"}
      </button>
      {state.phase !== "idle" && (
        <div className="learn-status" role="status">
          <LatticeLoader
            key={state.key}
            status={working ? "working" : state.phase}
            label="Reading merged pull requests"
            doneLabel="Finished in"
            errorLabel="Failed after"
            pattern="snake"
            color="var(--silver)"
            doneColor="var(--copper)"
            errorColor="var(--bad)"
            cellSize={4}
            fontSize={13}
          />
          {!working && <p className={state.phase === "error" ? "learn-msg learn-msg-bad" : "learn-msg"}>{state.message}</p>}
        </div>
      )}
    </div>
  );
}

function Section({ id, title, lede, children }: { id: string; title: string; lede: string; children: ReactNode }) {
  return (
    <section className="dash-section" aria-labelledby={id}>
      <div className="dash-section-head">
        <h2 id={id} className="dash-section-title serif">
          {title}
        </h2>
        <p className="dash-section-lede">{lede}</p>
      </div>
      {children}
    </section>
  );
}

export function RepoSettingsView({ installationId, repo, onApiError }: RepoSettingsProps) {
  const [data, setData] = useState<RepoSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setData(await settingsApi.repo(installationId, repo));
      setError(null);
    } catch (err) {
      setError(onApiError(err));
    }
  }, [installationId, repo, onApiError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Run a mutation, surface its message on failure, then re-read the counts. */
  const mutate = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        const out = await fn();
        void refresh();
        return out;
      } catch (err) {
        throw new Error(onApiError(err));
      }
    },
    [refresh, onApiError],
  );

  if (error && !data) {
    return (
      <p className="notice notice-bad" role="alert">
        {error}
      </p>
    );
  }
  if (!data) {
    return (
      <div className="dash-loading">
        <LatticeLoader label="Loading rules" pattern="spiral" color="var(--fog)" fontSize={13} cellSize={5} showTimer={false} />
      </div>
    );
  }

  const [owner, name] = data.repository.split("/");

  const addRule = async (rule: NewRule): Promise<void> => {
    await mutate(() => settingsApi.addRule(installationId, repo, rule));
  };
  const toggleCustom = (rule: TeamRule) => async (enabled: boolean) => {
    await mutate(() => settingsApi.patchRule(installationId, repo, rule.id, { enabled }));
  };
  const deleteCustom = (rule: TeamRule) => async () => {
    await mutate(() => settingsApi.deleteRule(installationId, repo, rule.id));
  };
  const toggleLearned = async (rule: TeamRule, enabled: boolean): Promise<void> => {
    await mutate(() => settingsApi.toggleLearned(installationId, repo, rule.rule, enabled));
  };
  const saveSources = async (sources: string[], allowPublic: boolean): Promise<void> => {
    await mutate(() => settingsApi.saveSources(installationId, repo, sources, allowPublic));
  };
  const learn = async (): Promise<string> => {
    const out = await mutate(() => settingsApi.learn(installationId, repo));
    if (out.status === "learned") return `Saved ${out.rules.length} ${out.rules.length === 1 ? "rule" : "rules"}.`;
    if (out.status === "unchanged") return "No new merged pull requests since the last run. Nothing changed.";
    return `Nothing to do: ${out.reason}.`;
  };

  return (
    <article className="repo">
      <header className="repo-head">
        <div>
          <h1 className="repo-title serif">
            <span className="repo-owner">{owner}/</span>
            {name}
          </h1>
          <p className="repo-sub">
            <span className="repo-count serif num">{data.effectiveCount}</span>
            <span>
              {data.effectiveCount === 1 ? "rule applies" : "rules apply"} to every review here.{" "}
              {learningLine(data.learning)}
            </span>
          </p>
        </div>
        <LearnNow onLearn={learn} />
      </header>

      {error && (
        <p className="notice notice-bad" role="alert">
          {error}
        </p>
      )}

      <Section
        id="custom-rules"
        title="Your rules"
        lede="Written by your team. The reviewer checks every pull request against them and quotes the reason when one is broken."
      >
        <RuleForm onAdd={addRule} />
        {data.rules.custom.length === 0 ? (
          <p className="empty-line">No custom rules yet. The first one you add applies from the next push.</p>
        ) : (
          <ul className="rules">
            {data.rules.custom.map((r) => (
              <RuleRow key={r.id} rule={r} onToggle={toggleCustom(r)} onDelete={deleteCustom(r)} />
            ))}
          </ul>
        )}
      </Section>

      <Section
        id="learned-rules"
        title="Learned from this repository"
        lede="Conventions the model drew from recent merged pull requests. Switch off any that don't hold; that only affects this repository."
      >
        {data.rules.own.length === 0 ? (
          <p className="empty-line">Nothing learned yet. Learn now reads the last ten merged pull requests.</p>
        ) : (
          <ul className="rules">
            {data.rules.own.map((r) => (
              <RuleRow key={r.id} rule={r} onToggle={(on) => toggleLearned(r, on)} />
            ))}
          </ul>
        )}
      </Section>

      <Section
        id="sources"
        title="Borrowed conventions"
        lede="Other repositories whose learned rules also apply here, such as a shared engineering-standards repository."
      >
        <Sources repository={data.repository} settings={data} onSave={saveSources} onToggleLearned={toggleLearned} />
      </Section>
    </article>
  );
}
