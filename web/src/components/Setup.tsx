import type { ReactNode } from "react";
import { OPENROUTER_BASE_URL } from "../../../src/llm/provider";
import { LOGIN_URL, type AuthState } from "../auth";
import { ModelForm } from "../dashboard/ModelForm";
import { InstallLink } from "./InstallLink";

/** Exactly what the GitHub App asks for; GitHub shows the same list on install. */
const PERMISSIONS = [
  { name: "Code", access: "Read only" },
  { name: "Pull requests", access: "Read, and write comments" },
  { name: "Repository details", access: "Read only" },
  { name: "Everything else", access: "No access" },
] as const;

const EXAMPLE_SETTINGS = {
  baseUrl: OPENROUTER_BASE_URL,
  keyHint: "",
  model: "z-ai/glm-5.3-flash",
  verifyModel: "deepseek/deepseek-v4-flash",
  contextLength: null,
  updatedBy: "",
  updatedAt: "",
};

function Permissions() {
  return (
    <dl className="permissions card">
      {PERMISSIONS.map((p) => (
        <div key={p.name} className="permission" data-none={p.access === "No access" || undefined}>
          <dt>{p.name}</dt>
          <dd>{p.access}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The real settings form, shown but not usable: `inert` takes it out of reach. */
function FormPreview() {
  return (
    <div className="form-preview card" inert aria-hidden="true">
      <ModelForm installationId={0} saved={EXAMPLE_SETTINGS} suggested={null} onSaved={() => {}} onApiError={() => ""} />
    </div>
  );
}

/** The summary comment from the same test review as the section above. */
function SummaryPreview() {
  return (
    <div className="summary-preview card">
      <p className="proof-author">
        <strong>prismai-bot</strong> <span className="proof-bot">bot</span>
      </p>
      <p className="summary-title">AI code review</p>
      <p>Left 2 inline comments across 1 reviewed file.</p>
      <p>
        <strong>Quality score:</strong> 75/100
        <br />
        <strong>Recommendation:</strong> Fix before merging
      </p>
      <p>Findings: 0 critical, 1 high, 1 medium, 0 low</p>
    </div>
  );
}

function Step({ n, title, visual, children }: { n: number; title: string; visual: ReactNode; children: ReactNode }) {
  return (
    <li className="step" data-reveal>
      <div className="step-copy">
        <h3 className="step-title serif">
          <span className="step-n" aria-hidden="true">
            {n}
          </span>
          {title}
        </h3>
        {children}
      </div>
      <div className="step-visual">{visual}</div>
    </li>
  );
}

interface SetupProps {
  auth: AuthState;
  installUrl: string | null;
}

export function Setup({ auth, installUrl }: SetupProps) {
  const canSignIn = auth.status === "signed-in" || auth.status === "signed-out";
  return (
    <section className="section setup" id="setup" aria-labelledby="setup-title">
      <div className="wrap">
        <h2 id="setup-title" className="section-title serif" data-reveal>
          Set up once. Every pull request after that is covered.
        </h2>
        <ol className="steps">
          <Step n={1} title="Install it on GitHub" visual={<Permissions />}>
            <p>
              Choose your account or organization, then every repository or only the ones you pick. Public and private both
              work. You can change the list later in GitHub’s settings.
            </p>
            <div className="step-actions">
              <InstallLink installUrl={installUrl} className="btn btn-ghost" />
            </div>
          </Step>
          <Step n={2} title="Add your key and two models" visual={<FormPreview />}>
            <p>
              GitHub brings you back here. Sign in, paste an API key, and pick the model that looks for bugs and the model
              that argues back. PRism tests both before it saves.
            </p>
            <p className="step-note">
              You need to be an administrator of every repository you installed it on, because the key is shared by all of
              them.
            </p>
            {canSignIn && (
              <div className="step-actions">
                <a href={auth.status === "signed-in" ? "/setup" : LOGIN_URL}>
                  {auth.status === "signed-in" ? "Open your settings" : "Already installed? Sign in"}
                </a>
              </div>
            )}
          </Step>
          <Step n={3} title="Open a pull request" visual={<SummaryPreview />}>
            <p>
              That’s it. PRism comments on the lines that matter and adds one summary. Push again and it reviews the
              new code without repeating itself. Drafts wait until you mark them ready.
            </p>
            <p className="step-note">This test review took 84 seconds. Bigger pull requests take longer.</p>
          </Step>
        </ol>
      </div>
    </section>
  );
}
