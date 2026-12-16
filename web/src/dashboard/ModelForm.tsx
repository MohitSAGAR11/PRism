import { useId, useRef, useState, type FormEvent } from "react";
import { normalizeBaseUrl, PROVIDER_PRESETS } from "../../../src/llm/provider";
import { messageOf, settingsApi, type ModelOption, type ModelSettings } from "./api";
import { ModelField } from "./ModelField";

export interface SuggestedModels {
  model: string;
  verifyModel: string;
}

interface ModelFormProps {
  installationId: number;
  saved: ModelSettings["settings"];
  /** Filled in for a first-time OpenRouter user, so the form is one key away from done. */
  suggested: SuggestedModels | null;
  onSaved: (next: ModelSettings) => void;
  onApiError: (err: unknown) => string;
}

const CUSTOM = "custom";
const MIN_CONTEXT = 4_000;

type ListState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; count: number }
  | { status: "failed"; message: string };

function presetOf(baseUrl: string): string {
  return PROVIDER_PRESETS.find((p) => p.baseUrl === baseUrl)?.id ?? CUSTOM;
}

function listLine(list: ListState): string | null {
  switch (list.status) {
    case "idle":
      return null;
    case "loading":
      return "Loading the models this key can use";
    case "ready":
      return list.count > 0
        ? `${list.count} models available to this key.`
        : "This provider lists no models. Type the names from its documentation.";
    case "failed":
      return `${list.message} You can still type the model names.`;
  }
}

export function ModelForm({ installationId, saved, suggested, onSaved, onApiError }: ModelFormProps) {
  const [choice, setChoice] = useState(() => (saved ? presetOf(saved.baseUrl) : "openrouter"));
  const [customUrl, setCustomUrl] = useState(() => (saved && presetOf(saved.baseUrl) === CUSTOM ? saved.baseUrl : ""));
  const [key, setKey] = useState("");
  const [model, setModel] = useState(saved?.model ?? suggested?.model ?? "");
  const [verifyModel, setVerifyModel] = useState(saved?.verifyModel ?? suggested?.verifyModel ?? "");
  const [context, setContext] = useState(saved?.contextLength ? String(saved.contextLength) : "");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [list, setList] = useState<ListState>({ status: "idle" });
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** The address and key the list was last asked for, so it loads once for each. */
  const listedFor = useRef("");
  const ids = { url: useId(), key: useId(), keyHint: useId(), context: useId(), provider: useId() };

  const preset = PROVIDER_PRESETS.find((p) => p.id === choice);
  const url = preset ? ({ ok: true, value: preset.baseUrl } as const) : normalizeBaseUrl(customUrl);
  const hasSavedKey = saved !== null && url.ok && url.value === saved.baseUrl;
  const contextTokens = context.trim() === "" ? undefined : Number(context);

  const problems = {
    url: url.ok ? null : url.message,
    key: key.trim() || hasSavedKey ? null : "Enter an API key for this provider.",
    model: model.trim() ? null : "Choose the model that looks for problems.",
    verifyModel: verifyModel.trim() ? null : "Choose the model that checks them.",
    context:
      contextTokens === undefined || (Number.isInteger(contextTokens) && contextTokens >= MIN_CONTEXT)
        ? null
        : `Enter a whole number of tokens, at least ${MIN_CONTEXT}, or leave it empty.`,
  };
  const shown = (problem: string | null): string | null => (tried ? problem : null);

  /** A different address or key can use different models. */
  function forgetList(): void {
    listedFor.current = "";
    setModels([]);
    setList({ status: "idle" });
    setResult(null);
  }

  function choose(id: string): void {
    const isSaved = saved !== null && presetOf(saved.baseUrl) === id;
    const fallback = id === "openrouter" ? suggested : null;
    setChoice(id);
    setKey("");
    setModel(isSaved ? saved.model : (fallback?.model ?? ""));
    setVerifyModel(isSaved ? saved.verifyModel : (fallback?.verifyModel ?? ""));
    setContext(isSaved && saved.contextLength ? String(saved.contextLength) : "");
    setTried(false);
    forgetList();
  }

  async function loadModels(): Promise<void> {
    if (!url.ok || problems.key) return;
    const wanted = `${url.value} ${key.trim()}`;
    if (listedFor.current === wanted) return;
    listedFor.current = wanted;
    setList({ status: "loading" });
    try {
      const found = await settingsApi.listModels(installationId, { baseUrl: url.value, apiKey: key.trim() || undefined });
      if (listedFor.current !== wanted) return;
      setModels(found);
      setList({ status: "ready", count: found.length });
    } catch (err) {
      if (listedFor.current !== wanted) return;
      listedFor.current = ""; // opening the field again tries again
      setList({ status: "failed", message: onApiError(err) });
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setTried(true);
    setResult(null);
    if (!url.ok || Object.values(problems).some((p) => p !== null)) return;
    setSaving(true);
    try {
      const next = await settingsApi.saveModel(installationId, {
        baseUrl: url.value,
        apiKey: key.trim() || undefined,
        model: model.trim(),
        verifyModel: verifyModel.trim(),
        contextLength: preset ? undefined : contextTokens,
      });
      setKey("");
      setTried(false);
      setResult({ ok: true, text: "Both models answered. They review every pull request opened or updated from now on." });
      onSaved(next);
    } catch (err) {
      setResult({ ok: false, text: onApiError(err) || messageOf(err) });
    } finally {
      setSaving(false);
    }
  }

  const status = listLine(list);

  return (
    <form className="model-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <fieldset className="providers">
        <legend className="field-label">Provider</legend>
        <div className="provider-options">
          {[...PROVIDER_PRESETS.map((p) => ({ id: p.id, name: p.name })), { id: CUSTOM, name: "Another URL" }].map((p) => (
            <label key={p.id} className="provider">
              <input type="radio" name={ids.provider} value={p.id} checked={choice === p.id} onChange={() => choose(p.id)} />
              <span>{p.name}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {!preset && (
        <div className="model-form-pair">
          <div>
            <label className="field-label" htmlFor={ids.url}>
              API base URL
            </label>
            <input
              id={ids.url}
              className="field"
              type="url"
              inputMode="url"
              placeholder="https://api.example.com/v1"
              value={customUrl}
              onChange={(e) => {
                setCustomUrl(e.target.value);
                forgetList();
              }}
              aria-invalid={shown(problems.url) !== null}
              aria-describedby={`${ids.url}-hint`}
            />
            <p id={`${ids.url}-hint`} className={shown(problems.url) ? "field-hint field-error" : "field-hint"}>
              {shown(problems.url) ?? "Any public https address that speaks the OpenAI chat completions API."}
            </p>
          </div>
          <div>
            <label className="field-label" htmlFor={ids.context}>
              Context length (optional)
            </label>
            <input
              id={ids.context}
              className="field num"
              inputMode="numeric"
              placeholder="128000"
              value={context}
              onChange={(e) => setContext(e.target.value)}
              aria-invalid={shown(problems.context) !== null}
              aria-describedby={`${ids.context}-hint`}
            />
            <p id={`${ids.context}-hint`} className={shown(problems.context) ? "field-hint field-error" : "field-hint"}>
              {shown(problems.context) ?? "In tokens. Set it if your models hold less than 128,000."}
            </p>
          </div>
        </div>
      )}

      <div>
        <label className="field-label" htmlFor={ids.key}>
          API key
        </label>
        <input
          id={ids.key}
          className="field"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={500}
          placeholder={
            hasSavedKey ? `Saved key${saved.keyHint ? ` ending in ${saved.keyHint}` : ""}. Leave empty to keep it.` : "Paste the key"
          }
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            forgetList();
          }}
          aria-invalid={shown(problems.key) !== null}
          aria-describedby={ids.keyHint}
        />
        <p id={ids.keyHint} className={shown(problems.key) ? "field-hint field-error" : "field-hint"}>
          {shown(problems.key) ?? `Encrypted before it is stored, never shown again, and only sent to ${preset?.name ?? "this address"}.`}{" "}
          {preset && (
            <a href={preset.keyUrl} target="_blank" rel="noopener noreferrer">
              Get a key from {preset.name}
            </a>
          )}
        </p>
      </div>

      <div className="model-form-pair">
        <ModelField
          label="Finds problems"
          hint="Reads the whole diff. A strong coding model is worth it here."
          value={model}
          onChange={setModel}
          models={models}
          onOpen={() => void loadModels()}
          error={shown(problems.model)}
        />
        <ModelField
          label="Tries to refute them"
          hint="Use a different model from the first, so they do not share blind spots."
          value={verifyModel}
          onChange={setVerifyModel}
          models={models}
          onOpen={() => void loadModels()}
          error={shown(problems.verifyModel)}
        />
      </div>

      <div className="model-form-foot">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? "Testing both models" : "Test and save"}
        </button>
        <p className="model-form-status" role="status">
          {saving ? "Sending one short request to each. This can take a minute." : status}
        </p>
      </div>
      {result && (
        <p className={result.ok ? "notice notice-ok" : "notice notice-bad"} role={result.ok ? "status" : "alert"}>
          {result.text}
        </p>
      )}
    </form>
  );
}
