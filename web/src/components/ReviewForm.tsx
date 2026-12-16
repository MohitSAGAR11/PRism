import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import type { DemoConfig } from "../api";
import { looksLikePullUrl } from "../format";

interface ReviewFormProps {
  config: DemoConfig | null;
  running: boolean;
  url: string;
  onUrlChange: (url: string) => void;
  keyOpen: boolean;
  onKeyOpenChange: (open: boolean) => void;
  apiKey: string;
  onApiKeyChange: (key: string) => void;
  onSubmit: (url: string) => void;
  keyInputRef: RefObject<HTMLInputElement | null>;
}

function quotaLine(config: DemoConfig | null, hasKey: boolean): string {
  if (!config) return "Public pull requests only. Nothing is written to GitHub.";
  if (hasKey) return "Using your key for this review only.";
  if (!config.quota.serverKey) return "This deployment has no shared key. Bring your own to run a review.";
  const { remaining, limit } = config.quota;
  return `${remaining} of ${limit} shared reviews left this hour. Samples and repeat reviews are free.`;
}

export function ReviewForm({
  config,
  running,
  url,
  onUrlChange,
  keyOpen,
  onKeyOpenChange,
  apiKey,
  onApiKeyChange,
  onSubmit,
  keyInputRef,
}: ReviewFormProps) {
  const [touched, setTouched] = useState(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const ids = { url: useId(), urlHint: useId(), key: useId(), keyHint: useId() };

  const invalid = touched && url.trim() !== "" && !looksLikePullUrl(url);
  const hint = invalid
    ? "Use the pull request's own URL, like github.com/owner/repo/pull/123."
    : quotaLine(config, apiKey.trim() !== "");

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    setTouched(true);
    if (!looksLikePullUrl(url)) {
      urlInput.current?.focus();
      return;
    }
    onSubmit(url.trim());
  }

  return (
    <form className="review-form" onSubmit={handleSubmit} noValidate>
      <label htmlFor={ids.url} className="visually-hidden">
        Public pull request URL
      </label>
      <div className="url-unit" data-invalid={invalid || undefined}>
        <input
          ref={urlInput}
          id={ids.url}
          className="url-input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="github.com/owner/repo/pull/123"
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          onBlur={() => setTouched(true)}
          aria-invalid={invalid}
          aria-describedby={ids.urlHint}
        />
        <button type="submit" className="btn btn-primary url-submit" disabled={running}>
          {running ? "Reviewing" : "Review"}
        </button>
      </div>
      <p id={ids.urlHint} className={invalid ? "field-hint field-error" : "field-hint"} aria-live="polite">
        {hint}
      </p>

      <div className="key">
        <button
          type="button"
          className="link-button"
          aria-expanded={keyOpen}
          aria-controls={ids.key}
          onClick={() => onKeyOpenChange(!keyOpen)}
        >
          {keyOpen ? "Hide your key" : "Use your own OpenRouter key"}
        </button>
        {keyOpen && (
          <div className="key-field">
            <label htmlFor={ids.key} className="visually-hidden">
              OpenRouter API key
            </label>
            <input
              ref={keyInputRef}
              id={ids.key}
              className="field mono"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-or-v1-…"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              aria-describedby={ids.keyHint}
            />
            <p id={ids.keyHint} className="field-hint">
              Sent with this one request, used for its model calls, then dropped. Never logged, stored, or cached.
            </p>
          </div>
        )}
      </div>
    </form>
  );
}
