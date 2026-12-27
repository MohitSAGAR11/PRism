import { useId, useRef, useState, type KeyboardEvent } from "react";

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
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read        # never write
  pull-requests: write

jobs:
  review:
    # drafts wait until they are ready
    if: \${{ !github.event.pull_request.draft }}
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

/** For people who would rather not install the App. */
export function OtherWays() {
  return (
    <section className="section other-ways" id="other-ways" aria-labelledby="other-title">
      <div className="wrap other-grid">
        <div data-reveal>
          <h2 id="other-title" className="section-title-sm serif">
            Prefer to run it yourself?
          </h2>
          <p>
            The same reviewer runs in your terminal, where it can check your work before you push, or as a GitHub Action
            inside your own workflow. Neither one needs the App or this server.
          </p>
        </div>
        <Snippets />
      </div>
    </section>
  );
}
