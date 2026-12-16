import { useId, useRef, useState, type KeyboardEvent } from "react";
import { LOGIN_URL, type AuthState } from "../auth";
import GradientASCII from "../vendor/GradientASCII";
import { GitHubIcon } from "./Wordmark";

// Until the package is on npm; then this becomes `npx prism-reviewer init`.
const CLI = `# install from source
git clone https://github.com/MohitSAGAR11/PRism prism
cd prism && npm install && npm run build:cli
npm install --global ./cli

# save an API key and choose your models
prism-reviewer init

# review what you are working on, before you push
prism-reviewer review

# review any pull request
prism-reviewer review owner/repo#123

# add the GitHub Action to a repository
prism-reviewer setup`;

const WORKFLOW = `name: PRism review
on:
  pull_request_target:
    types: [opened, synchronize, reopened]

permissions:
  contents: read        # never write
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: MohitSAGAR11/PRism@main
        with:
          api-key: \${{ secrets.PRISM_API_KEY }}
          # any OpenAI-compatible provider
          base-url: https://openrouter.ai/api/v1`;

const TABS = [
  { id: "cli", label: "Command line", file: "Terminal", code: CLI },
  { id: "action", label: "GitHub Action", file: ".github/workflows/prism.yml", code: WORKFLOW },
] as const;

function SettingsLink({ auth }: { auth: AuthState }) {
  if (auth.status === "signed-in") return <a href="/setup">Open your settings</a>;
  if (auth.status === "signed-out") return <a href={LOGIN_URL}>Already installed? Sign in</a>;
  return null;
}

function Snippets() {
  const [tab, setTab] = useState(0);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();
  const current = TABS[tab] ?? TABS[0];

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied("done");
    } catch {
      setCopied("failed");
    }
    window.setTimeout(() => setCopied("idle"), 2000);
  }

  function handleKey(e: KeyboardEvent): void {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = (tab + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length;
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  const label = copied === "done" ? "Copied" : copied === "failed" ? "Copy blocked" : "Copy";

  return (
    <div className="snippet" data-reveal>
      <div className="snippet-head">
        <div className="snippet-tabs" role="tablist" aria-label="Other ways to run PRism" onKeyDown={handleKey}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-${t.id}`}
              aria-selected={i === tab}
              aria-controls={`${id}-panel`}
              tabIndex={i === tab ? 0 : -1}
              className="snippet-tab"
              onClick={() => setTab(i)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-small" onClick={() => void copy()} aria-live="polite">
          {label}
        </button>
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${current.id}`}>
        <p className="snippet-file mono">{current.file}</p>
        <pre tabIndex={0} aria-label={current.file}>
          <code>{current.code}</code>
        </pre>
      </div>
    </div>
  );
}

interface InstallProps {
  auth: AuthState;
  /** Null when this server runs the demo without a GitHub App. */
  installUrl: string | null;
}

export function Install({ auth, installUrl }: InstallProps) {
  return (
    <section className="section install" id="install" aria-labelledby="install-title">
      <div className="install-glow" aria-hidden="true">
        <GradientASCII
          shape="rise"
          colors={["#3a2416", "#7d5537", "#cc9166", "#f0d6b6"]}
          characters=" .:-=+<>{}#"
          fontFamily='"JetBrains Mono Variable", ui-monospace, Menlo, Consolas, monospace'
          cellSize={14}
          density={0.6}
          glyphOpacity={0.7}
          gradientOpacity={0.3}
          glow={0.15}
          softness={0.7}
          speed={0.5}
          grain={0.04}
          mouseInteraction={false}
          clickEffect="none"
        />
      </div>
      <div className="wrap install-grid">
        <div className="install-copy" data-reveal>
          <h2 id="install-title" className="section-title serif">
            Put it on every pull request.
          </h2>
          {installUrl ? (
            <>
              <p>
                Install the GitHub App, paste an API key from OpenRouter, OpenAI, Groq or any OpenAI-compatible provider,
                and pick two models. Pull requests get a review within minutes of opening. It comments, and never
                approves, blocks, or runs your code.
              </p>
              <div className="install-actions">
                <a className="btn btn-primary" href={installUrl}>
                  <GitHubIcon />
                  Install on GitHub
                </a>
                <SettingsLink auth={auth} />
              </div>
            </>
          ) : (
            <>
              <p>
                Add the workflow with a key from OpenRouter, OpenAI, Groq or any OpenAI-compatible provider, or run it
                from your terminal. It comments, and never approves, blocks, or runs your code.
              </p>
              <div className="install-actions">
                <a
                  className="btn btn-primary"
                  href="https://github.com/MohitSAGAR11/PRism"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <GitHubIcon />
                  Source and docs on GitHub
                </a>
              </div>
            </>
          )}
        </div>
        <Snippets />
      </div>
    </section>
  );
}
