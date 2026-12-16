import { useState } from "react";
import { PROVIDER_PRESETS } from "../../../src/llm/provider";
import { loginUrl } from "../auth";
import { settingsApi, type ModelSettings } from "./api";
import { ModelForm, type SuggestedModels } from "./ModelForm";

interface ModelSettingsViewProps {
  installationId: number;
  /** The GitHub user or organization the App is installed on. */
  account: string;
  data: ModelSettings;
  suggested: SuggestedModels | null;
  onChange: (next: ModelSettings) => void;
  onApiError: (err: unknown) => string;
}

function providerName(baseUrl: string): string {
  return PROVIDER_PRESETS.find((p) => p.baseUrl === baseUrl)?.name ?? new URL(baseUrl).host;
}

function savedLine(settings: NonNullable<ModelSettings["settings"]>): string {
  const when = new Date(settings.updatedAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  return `@${settings.updatedBy}, ${when}`;
}

function Current({ settings }: { settings: NonNullable<ModelSettings["settings"]> }) {
  const rows: Array<[string, string, boolean]> = [
    ["Provider", providerName(settings.baseUrl), false],
    ["Finds problems", settings.model, true],
    ["Tries to refute them", settings.verifyModel, true],
    ["Saved by", savedLine(settings), false],
  ];
  return (
    <dl className="ledger">
      {rows.map(([term, value, code]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd className={code ? "mono" : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RemoveKey({ onRemove }: { onRemove: () => Promise<void> }) {
  const [step, setStep] = useState<"idle" | "confirm" | "removing">("idle");
  const [error, setError] = useState<string | null>(null);

  async function handleClick(): Promise<void> {
    if (step === "idle") return setStep("confirm");
    setStep("removing");
    setError(null);
    try {
      await onRemove();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the key.");
    }
    setStep("idle");
  }

  return (
    <section className="dash-section" aria-labelledby="remove-key">
      <div className="dash-section-head">
        <h2 id="remove-key" className="dash-section-title serif">
          Remove the key
        </h2>
        <p className="dash-section-lede">
          Reviews stop at once, and the stored key is deleted. Your rules stay. Uninstalling the App deletes both.
        </p>
      </div>
      <button
        type="button"
        className="btn btn-danger"
        data-confirming={step !== "idle" || undefined}
        disabled={step === "removing"}
        onClick={() => void handleClick()}
        onBlur={() => step === "confirm" && setStep("idle")}
      >
        {step === "idle" ? "Remove key" : step === "confirm" ? "Press again to remove it" : "Removing"}
      </button>
      {error && (
        <p className="notice notice-bad" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function ModelSettingsView({ installationId, account, data, suggested, onChange, onApiError }: ModelSettingsViewProps) {
  const { configured, canEdit, settings, reviewsPerDay } = data;

  async function remove(): Promise<void> {
    try {
      await settingsApi.deleteModel(installationId);
    } catch (err) {
      throw new Error(onApiError(err));
    }
    onChange({ ...data, configured: false, settings: null });
  }

  return (
    <>
      <header className="model-head">
        <h1 className="repo-title serif">{configured ? "API key and models" : "Add an API key to start."}</h1>
        <p className="model-lede">
          {configured
            ? `Every review on ${account} runs on these models and is billed to this key, up to ${reviewsPerDay} reviews a day.`
            : `PRism is installed on ${account}, and waits for a key before it reviews anything. ` +
              `You pay your provider directly, for up to ${reviewsPerDay} reviews a day.`}
        </p>
        {settings && !configured && (
          <p className="notice notice-bad">The saved key can no longer be read by this server. Enter it again to resume reviews.</p>
        )}
      </header>

      {settings && <Current settings={settings} />}

      {canEdit ? (
        <section className="dash-section" aria-label={configured ? "Change the key or models" : "Key and models"}>
          {configured && (
            <div className="dash-section-head">
              <h2 className="dash-section-title serif">Change it</h2>
            </div>
          )}
          <ModelForm
            installationId={installationId}
            saved={settings}
            suggested={suggested}
            onSaved={onChange}
            onApiError={onApiError}
          />
        </section>
      ) : (
        <div className="notice model-locked">
          <p>
            Only someone who administers every repository PRism is installed on can change this. If that is you, sign in
            again: it is checked at sign-in and lasts a day.
          </p>
          <a className="btn btn-small" href={loginUrl(installationId)}>
            Sign in again
          </a>
        </div>
      )}

      {canEdit && settings && <RemoveKey onRemove={remove} />}
    </>
  );
}
