import { useId, useMemo, useState, type FormEvent } from "react";
import { ApiError, type RepoSettings, type TeamRule } from "./api";
import { RuleRow } from "./RuleRow";

const MAX_SOURCES = 10;
const REPO_RE = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

/** "owner/repo" from either form the API accepts, or null. */
function normalise(input: string): string | null {
  const m = REPO_RE.exec(input.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

interface SourcesProps {
  repository: string;
  settings: RepoSettings;
  onSave: (sources: string[], allowPublic: boolean) => Promise<void>;
  onToggleLearned: (rule: TeamRule, enabled: boolean) => Promise<void>;
}

export function Sources({ repository, settings, onSave, onToggleLearned }: SourcesProps) {
  const saved = useMemo(() => settings.sources.map((s) => s.repository), [settings.sources]);
  const [draft, setDraft] = useState<string[]>(saved);
  const [allowPublic, setAllowPublic] = useState(settings.sources.some((s) => s.visibility === "public"));
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "bad"; text: string; missing: string[] } | null>(null);
  const ids = { input: useId(), hint: useId() };

  const dirty =
    draft.length !== saved.length ||
    draft.some((d, i) => !same(d, saved[i] ?? "")) ||
    allowPublic !== settings.sources.some((s) => s.visibility === "public");

  function add(e: FormEvent): void {
    e.preventDefault();
    const name = normalise(input);
    if (!name) {
      setInputError("Use owner/repo or a github.com repository URL.");
      return;
    }
    if (same(name, repository)) {
      setInputError("A repository already uses its own learned rules.");
      return;
    }
    if (draft.some((d) => same(d, name))) {
      setInputError(`${name} is already in the list.`);
      return;
    }
    if (draft.length >= MAX_SOURCES) {
      setInputError(`Up to ${MAX_SOURCES} sources per repository.`);
      return;
    }
    setDraft([...draft, name]);
    setInput("");
    setInputError(null);
    setResult(null);
  }

  async function save(): Promise<void> {
    setSaving(true);
    setResult(null);
    try {
      await onSave(draft, allowPublic);
      setResult({ tone: "ok", text: "Saved. New sources learn in the background; their rules appear below in a minute.", missing: [] });
    } catch (err) {
      const missing = err instanceof ApiError ? err.missing : [];
      setResult({ tone: "bad", text: err instanceof Error ? err.message : "Could not save the sources.", missing });
    } finally {
      setSaving(false);
    }
  }

  const missing = result?.missing ?? [];

  return (
    <>
      <form className="sources-add" onSubmit={add} noValidate>
        <label className="visually-hidden" htmlFor={ids.input}>
          Add a source repository
        </label>
        <div className="url-unit url-unit-compact" data-invalid={inputError ? true : undefined}>
          <input
            id={ids.input}
            className="url-input mono"
            placeholder="owner/engineering-standards"
            value={input}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setInput(e.target.value);
              setInputError(null);
            }}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={ids.hint}
          />
          <button type="submit" className="btn btn-small url-submit-ghost">
            Add
          </button>
        </div>
        <p id={ids.hint} className={inputError ? "field-hint field-error" : "field-hint"}>
          {inputError ?? `${draft.length} of ${MAX_SOURCES}. Their learned rules also apply to ${repository}.`}
        </p>
      </form>

      {draft.length > 0 && (
        <ul className="source-pills" aria-label="Sources">
          {draft.map((name) => {
            const isMissing = missing.some((m) => same(m, name));
            return (
              <li key={name} className="source-pill" data-missing={isMissing || undefined}>
                <span className="mono">{name}</span>
                <button
                  type="button"
                  className="source-remove"
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    setDraft(draft.filter((d) => !same(d, name)));
                    setResult(null);
                  }}
                >
                  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                    <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="sources-save">
        <label className="check">
          <input type="checkbox" checked={allowPublic} onChange={(e) => setAllowPublic(e.target.checked)} />
          Allow public repositories outside this installation
        </label>
        <button type="button" className="btn btn-ghost btn-small" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving" : "Save sources"}
        </button>
      </div>
      {result && (
        <p className={result.tone === "ok" ? "notice" : "notice notice-bad"} role={result.tone === "bad" ? "alert" : "status"}>
          {result.text}
          {result.missing.length > 0 && <> Not usable: {result.missing.join(", ")}.</>}
        </p>
      )}

      {settings.rules.sources.length > 0 && (
        <div className="source-rules">
          {settings.rules.sources.map((src) => (
            <details key={src.repository} className="source-group">
              <summary>
                <span className="mono">{src.repository}</span>
                <span className="tag">{src.visibility === "public" ? "Public" : "Installed"}</span>
                <span className="source-count num">
                  {src.rules.length === 0 ? "Not learned yet" : `${src.rules.length} ${src.rules.length === 1 ? "rule" : "rules"}`}
                </span>
              </summary>
              {src.rules.length === 0 ? (
                <p className="empty-line">Learning runs in the background after saving. Reload in a minute to see its rules.</p>
              ) : (
                <ul className="rules">
                  {src.rules.map((r) => (
                    <RuleRow key={r.id} rule={r} onToggle={(on) => onToggleLearned(r, on)} />
                  ))}
                </ul>
              )}
            </details>
          ))}
        </div>
      )}
    </>
  );
}
