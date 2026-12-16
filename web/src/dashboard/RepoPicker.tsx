import { useId, useState } from "react";
import type { Installation, Repo } from "./api";

interface RepoPickerProps {
  installations: Installation[] | null;
  repos: Repo[] | null;
  installationId: number | null;
  repo: string | null;
  /** Null until known. */
  hasKey: boolean | null;
  showingModels: boolean;
  onShowModels: () => void;
  onInstallation: (id: number) => void;
  onRepo: (fullName: string) => void;
}

function LockIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className="lock">
      <path
        d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const FILTER_FROM = 8;

export function RepoPicker({
  installations,
  repos,
  installationId,
  repo,
  hasKey,
  showingModels,
  onShowModels,
  onInstallation,
  onRepo,
}: RepoPickerProps) {
  const [filter, setFilter] = useState("");
  const ids = { inst: useId(), filter: useId() };
  const needle = filter.trim().toLowerCase();
  const shown = (repos ?? []).filter((r) => !needle || r.fullName.toLowerCase().includes(needle));

  return (
    <aside className="picker" aria-label="Settings">
      {installations && installations.length > 1 && (
        <div className="picker-block">
          <label className="field-label" htmlFor={ids.inst}>
            Installation
          </label>
          <select
            id={ids.inst}
            className="field"
            value={installationId ?? ""}
            onChange={(e) => onInstallation(Number(e.target.value))}
          >
            {installations.map((i) => (
              <option key={i.id} value={i.id}>
                {i.account} ({i.accountType === "Organization" ? "organization" : "personal"})
              </option>
            ))}
          </select>
        </div>
      )}
      {installations?.length === 1 && installations[0] && (
        <p className="picker-account">
          <span className="picker-account-name">{installations[0].account}</span>
          <span className="picker-account-kind">
            {installations[0].accountType === "Organization" ? "Organization" : "Personal account"}
          </span>
        </p>
      )}

      {hasKey !== null && (
        <button
          type="button"
          className="picker-repo picker-models"
          aria-current={showingModels || undefined}
          onClick={onShowModels}
        >
          <span>API key and models</span>
          {!hasKey && <span className="picker-needed">Needed</span>}
        </button>
      )}

      {repos && repos.length >= FILTER_FROM && (
        <div className="picker-block">
          <label className="visually-hidden" htmlFor={ids.filter}>
            Filter repositories
          </label>
          <input
            id={ids.filter}
            className="field field-compact"
            type="search"
            placeholder={`Filter ${repos.length} repositories`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}

      {repos && repos.length > 0 && (
        <ul className="picker-list">
          {shown.map((r) => {
            const [owner, name] = r.fullName.split("/");
            const current = !showingModels && r.fullName.toLowerCase() === repo?.toLowerCase();
            return (
              <li key={r.id}>
                <button
                  type="button"
                  className="picker-repo"
                  aria-current={current || undefined}
                  onClick={() => onRepo(r.fullName)}
                >
                  <span className="picker-repo-name">
                    <span className="picker-owner">{owner}/</span>
                    {name}
                  </span>
                  {r.private && (
                    <span className="picker-private" title="Private">
                      <LockIcon />
                      <span className="visually-hidden">Private</span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="picker-none">No repository matches “{filter.trim()}”.</li>}
        </ul>
      )}
    </aside>
  );
}
