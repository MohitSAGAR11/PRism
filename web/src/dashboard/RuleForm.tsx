import { useId, useState, type FormEvent } from "react";
import { CATEGORIES, CATEGORY_LABEL, SEVERITIES, type Category, type NewRule, type Severity } from "./api";

const RULE_MAX = 500;
const RATIONALE_MAX = 1000;

interface RuleFormProps {
  /** Rejects with the message to show; resolves once the rule is saved. */
  onAdd: (rule: NewRule) => Promise<void>;
}

export function RuleForm({ onAdd }: RuleFormProps) {
  const [rule, setRule] = useState("");
  const [rationale, setRationale] = useState("");
  const [category, setCategory] = useState<Category>("bug");
  const [severity, setSeverity] = useState<Severity>("medium");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const ids = { rule: useId(), why: useId(), cat: useId(), sev: useId(), err: useId() };

  const missingRule = tried && rule.trim() === "";
  const missingWhy = tried && rationale.trim() === "";

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setTried(true);
    if (!rule.trim() || !rationale.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onAdd({ rule: rule.trim(), rationale: rationale.trim(), category, severity });
      setRule("");
      setRationale("");
      setTried(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that rule.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="rule-form" onSubmit={(e) => void handleSubmit(e)} noValidate aria-describedby={error ? ids.err : undefined}>
      <div className="rule-form-field rule-form-wide">
        <label className="field-label" htmlFor={ids.rule}>
          Rule
        </label>
        <input
          id={ids.rule}
          className="field"
          maxLength={RULE_MAX}
          placeholder="Never log access tokens or API keys"
          value={rule}
          onChange={(e) => setRule(e.target.value)}
          aria-invalid={missingRule}
        />
        {missingRule && <p className="field-hint field-error">Write the rule as one sentence the reviewer can check.</p>}
      </div>
      <div className="rule-form-field rule-form-wide">
        <label className="field-label" htmlFor={ids.why}>
          Why it matters
        </label>
        <textarea
          id={ids.why}
          className="field"
          maxLength={RATIONALE_MAX}
          rows={2}
          placeholder="Logs are kept for 90 days and shared with support."
          value={rationale}
          onChange={(e) => setRationale(e.target.value)}
          aria-invalid={missingWhy}
        />
        {missingWhy && (
          <p className="field-hint field-error">Give the reason: the reviewer quotes it when it flags a violation.</p>
        )}
      </div>
      <div className="rule-form-field">
        <label className="field-label" htmlFor={ids.cat}>
          Category
        </label>
        <select id={ids.cat} className="field" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </div>
      <div className="rule-form-field">
        <label className="field-label" htmlFor={ids.sev}>
          Severity
        </label>
        <select id={ids.sev} className="field" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s[0]?.toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>
      <div className="rule-form-submit">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? "Adding" : "Add rule"}
        </button>
        {error && (
          <p id={ids.err} className="field-hint field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
