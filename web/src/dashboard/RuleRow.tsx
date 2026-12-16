import { useEffect, useState } from "react";
import { CATEGORY_LABEL, type TeamRule } from "./api";

const SEVERITY_LABEL = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;
const CONFIRM_MS = 4000;

interface RuleRowProps {
  rule: TeamRule;
  /** Resolves when saved; rejects with the reason to show. */
  onToggle: (enabled: boolean) => Promise<void>;
  onDelete?: () => Promise<void>;
}

export function RuleRow({ rule, onToggle, onDelete }: RuleRowProps) {
  const [enabled, setEnabled] = useState(rule.enabled);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setEnabled(rule.enabled), [rule.enabled]);

  useEffect(() => {
    if (!confirming) return;
    const id = window.setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => window.clearTimeout(id);
  }, [confirming]);

  async function toggle(): Promise<void> {
    const next = !enabled;
    setEnabled(next);
    setBusy(true);
    setError(null);
    try {
      await onToggle(next);
    } catch (err) {
      setEnabled(!next);
      setError(err instanceof Error ? err.message : "Could not save that change.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!onDelete) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that rule.");
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <li className="rule" data-off={!enabled || undefined}>
      <div className="rule-text">
        <p className="rule-body">{rule.rule}</p>
        <p className="rule-why">{rule.rationale}</p>
        <p className="rule-meta">
          <span className="rule-cat">{CATEGORY_LABEL[rule.category]}</span>
          <span className="sev" data-severity={rule.severity}>
            <span className="sev-dot" aria-hidden="true" />
            {SEVERITY_LABEL[rule.severity]}
          </span>
          {!enabled && <span className="rule-state">Off for this repository</span>}
        </p>
        {error && (
          <p className="rule-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="rule-controls">
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={enabled}
          aria-label={`Apply this rule: ${rule.rule}`}
          disabled={busy}
          onClick={() => void toggle()}
        />
        {onDelete && (
          <button
            type="button"
            className="rule-delete"
            data-confirming={confirming || undefined}
            disabled={busy}
            onClick={() => void remove()}
          >
            {confirming ? "Confirm delete" : "Delete"}
          </button>
        )}
      </div>
    </li>
  );
}
