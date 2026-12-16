import { useCallback, useEffect, useRef, useState } from "react";
import { fetchConfig, type DemoConfig } from "../api";
import { loginUrl, signOut } from "../auth";
import { Footer } from "../components/Footer";
import { GitHubIcon, Wordmark } from "../components/Wordmark";
import { useAuth } from "../hooks/use-auth";
import LatticeLoader from "../vendor/LatticeLoader";
import { ApiError, messageOf, settingsApi, type Installation, type ModelSettings, type Repo } from "./api";
import { ModelSettingsView } from "./ModelSettings";
import { RepoPicker } from "./RepoPicker";
import { RepoSettingsView } from "./RepoSettings";
import { SignInGate } from "./SignInGate";

interface Selection {
  installationId: number | null;
  repo: string | null;
  /** Null: whichever comes first, the missing API key or the repository. */
  view: "models" | "repo" | null;
}

function readSelection(): Selection {
  const q = new URLSearchParams(window.location.search);
  const id = Number(q.get("installation_id"));
  return {
    installationId: Number.isInteger(id) && id > 0 ? id : null,
    repo: q.get("repo"),
    view: q.get("view") === "models" ? "models" : q.get("repo") ? "repo" : null,
  };
}

/** Selection lives in the URL so a reload or a shared link lands on the same repository. */
function writeSelection(sel: Selection): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("auth_error");
  if (sel.installationId) url.searchParams.set("installation_id", String(sel.installationId));
  else url.searchParams.delete("installation_id");
  // Without a chosen view, a reload should decide afresh whether a key is needed.
  if (sel.repo && sel.view === "repo") url.searchParams.set("repo", sel.repo);
  else url.searchParams.delete("repo");
  if (sel.view === "models") url.searchParams.set("view", "models");
  else url.searchParams.delete("view");
  window.history.replaceState(null, "", url);
}

function Loading({ label }: { label: string }) {
  return (
    <div className="dash-loading">
      <LatticeLoader label={label} pattern="spiral" color="var(--fog)" fontSize={13} cellSize={5} showTimer={false} />
    </div>
  );
}

export function Dashboard() {
  const [auth, setAuth] = useAuth();
  const [authError] = useState(() => new URLSearchParams(window.location.search).get("auth_error"));
  const [selection, setSelection] = useState<Selection>(readSelection);
  const requested = useRef(selection.installationId);
  const [installations, setInstallations] = useState<Installation[] | null>(null);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [models, setModels] = useState<ModelSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [config, setConfig] = useState<DemoConfig | null>(null);
  /** The link named an installation that this sign-in does not cover. */
  const [missingInstallation, setMissingInstallation] = useState<number | null>(null);

  const signedIn = auth.status === "signed-in";

  /** Any 401 means the session ended: show the sign-in screen, keep the rest. */
  const onApiError = useCallback(
    (err: unknown): string => {
      if (err instanceof ApiError && err.status === 401) setAuth({ status: "signed-out" });
      return messageOf(err);
    },
    [setAuth],
  );

  const select = useCallback((next: Selection) => {
    setSelection(next);
    writeSelection(next);
  }, []);

  useEffect(() => {
    const c = new AbortController();
    // Only adds the install link and suggested models; the page works without it.
    fetchConfig(c.signal).then(setConfig).catch(() => undefined);
    return () => c.abort();
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    settingsApi
      .installations()
      .then((list) => {
        if (!live) return;
        setInstallations(list);
        if (requested.current !== null && !list.some((i) => i.id === requested.current)) {
          setMissingInstallation(requested.current);
        }
        setSelection((cur) => {
          const keep = list.some((i) => i.id === cur.installationId);
          const next = keep ? cur : { installationId: list[0]?.id ?? null, repo: null, view: null };
          writeSelection(next);
          return next;
        });
      })
      .catch((err: unknown) => live && setLoadError(onApiError(err)));
    return () => {
      live = false;
    };
  }, [signedIn, onApiError]);

  const installationId = selection.installationId;
  const known = installations?.some((i) => i.id === installationId) ?? false;
  useEffect(() => {
    if (!signedIn || installationId === null || !known) return;
    let live = true;
    setRepos(null);
    setModels(null);
    Promise.all([settingsApi.repos(installationId), settingsApi.model(installationId)])
      .then(([list, model]) => {
        if (!live) return;
        setRepos(list);
        setModels(model);
        setSelection((cur) => {
          const exists = list.some((r) => r.fullName.toLowerCase() === cur.repo?.toLowerCase());
          const next = { ...cur, installationId, repo: exists ? cur.repo : (list[0]?.fullName ?? null) };
          writeSelection(next);
          return next;
        });
      })
      .catch((err: unknown) => live && setLoadError(onApiError(err)));
    return () => {
      live = false;
    };
  }, [signedIn, installationId, known, onApiError]);

  async function handleSignOut(): Promise<void> {
    await signOut().catch(() => undefined);
    setAuth({ status: "signed-out" });
    setInstallations(null);
    setRepos(null);
    setModels(null);
  }

  const account = installations?.find((i) => i.id === installationId)?.account ?? "";
  const loaded = !loadError && repos !== null && models !== null;
  const showingModels = models !== null && (selection.view ?? (models.configured ? "repo" : "models")) === "models";

  return (
    <>
      <header className="topbar" data-scrolled>
        <div className="topbar-inner wrap">
          <Wordmark href="/" label="PRism home" />
          <p className="topbar-crumb">Settings</p>
          <div className="topbar-actions">
            {auth.status === "signed-in" && (
              <>
                <span className="topbar-user mono">@{auth.login}</span>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => void handleSignOut()}>
                  Sign out
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="dash">
        {auth.status === "loading" && <Loading label="Checking your session" />}
        {(auth.status === "signed-out" || auth.status === "unavailable") && (
          <SignInGate
            available={auth.status === "signed-out"}
            installationId={selection.installationId}
            authError={authError}
          />
        )}
        {signedIn && (
          <div className="dash-grid wrap">
            <RepoPicker
              installations={installations}
              repos={repos}
              installationId={selection.installationId}
              repo={selection.repo}
              hasKey={models?.configured ?? null}
              showingModels={showingModels}
              onShowModels={() => select({ ...selection, view: "models" })}
              onInstallation={(id) => select({ installationId: id, repo: null, view: null })}
              onRepo={(repo) => select({ ...selection, repo, view: "repo" })}
            />
            <section className="dash-main" aria-live="polite">
              {loadError && (
                <p className="notice notice-bad" role="alert">
                  {loadError}
                </p>
              )}
              {missingInstallation !== null && (
                <div className="notice dash-missing">
                  <p>
                    The installation you opened is not in your current sign-in. If it is new, or you were just given
                    write access, sign in again to load it.
                  </p>
                  <a className="btn btn-small" href={loginUrl(missingInstallation)}>
                    Sign in again
                  </a>
                </div>
              )}
              {!loadError && installations?.length === 0 && (
                <div className="dash-empty">
                  <h1 className="serif">Install PRism on your repositories.</h1>
                  <p>
                    Choose an account or organization and the repositories to review. You come back here to add your API
                    key. Already installed? You need write access to at least one of its repositories.
                  </p>
                  {config?.installUrl && (
                    <a className="btn btn-primary dash-empty-action" href={config.installUrl}>
                      <GitHubIcon />
                      Install on GitHub
                    </a>
                  )}
                </div>
              )}
              {loaded && !showingModels && repos.length === 0 && (
                <div className="dash-empty">
                  <h1 className="serif">No repositories you can manage here.</h1>
                  <p>
                    This installation has no repository where you have write access. Add one to the App&apos;s
                    installation on GitHub, then sign in again.
                  </p>
                </div>
              )}
              {!loadError && (installations === null || (!loaded && installations.length > 0)) && (
                <Loading label="Loading your settings" />
              )}
              {loaded && showingModels && installationId !== null && (
                <ModelSettingsView
                  key={installationId}
                  installationId={installationId}
                  account={account}
                  data={models}
                  suggested={config ? { model: config.model, verifyModel: config.verifyModel } : null}
                  onChange={(next) => {
                    setModels(next);
                    // Stay here after the first save, so its confirmation is seen.
                    select({ ...selection, view: "models" });
                  }}
                  onApiError={onApiError}
                />
              )}
              {loaded && !showingModels && !models.configured && repos.length > 0 && (
                <div className="notice dash-missing">
                  <p>Nothing is reviewed yet: {account} has no API key.</p>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => select({ ...selection, view: "models" })}
                  >
                    Add a key
                  </button>
                </div>
              )}
              {loaded && !showingModels && selection.installationId !== null && selection.repo && repos.length > 0 && (
                <RepoSettingsView
                  key={`${selection.installationId}/${selection.repo}`}
                  installationId={selection.installationId}
                  repo={selection.repo}
                  onApiError={onApiError}
                />
              )}
            </section>
          </div>
        )}
      </main>

      <Footer note="Your API key is stored encrypted and only ever sent to the provider you chose." />
    </>
  );
}
