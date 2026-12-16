import { loginUrl } from "../auth";
import { GitHubIcon } from "../components/Wordmark";
import GradientASCII from "../vendor/GradientASCII";

interface SignInGateProps {
  /** False when this server has no GitHub App sign-in configured. */
  available: boolean;
  /** Return to this installation after signing in. */
  installationId: number | null;
  authError: string | null;
}

export function SignInGate({ available, installationId, authError }: SignInGateProps) {
  return (
    <section className="gate" aria-labelledby="gate-title">
      <div className="gate-glow" aria-hidden="true">
        <GradientASCII
          shape="rise"
          colors={["#3a2416", "#7d5537", "#cc9166", "#f0d6b6"]}
          characters=" .:-=+<>{}#"
          fontFamily='"JetBrains Mono Variable", ui-monospace, Menlo, Consolas, monospace'
          cellSize={14}
          density={0.62}
          glyphOpacity={0.75}
          gradientOpacity={0.32}
          glow={0.18}
          softness={0.7}
          speed={0.5}
          grain={0.04}
          clickEffect="none"
        />
      </div>
      <div className="gate-copy">
        <h1 id="gate-title" className="gate-title serif">
          Set up reviews for your repositories.
        </h1>
        {available ? (
          <>
            <p className="gate-lede">
              Sign in with GitHub to add your API key, choose the two models that review your code, and write the rules
              every review should enforce.
            </p>
            {authError && (
              <p className="notice notice-bad" role="alert">
                {authError}
              </p>
            )}
            <a className="btn btn-primary gate-cta" href={loginUrl(installationId)}>
              <GitHubIcon />
              Sign in with GitHub
            </a>
            <p className="gate-fine">
              PRism reads which repositories you can push to. It never asks for access to your code through this
              sign-in.
            </p>
          </>
        ) : (
          <>
            <p className="gate-lede">
              This deployment runs the public demo only. Settings appear here once the PRism GitHub App and its
              sign-in are configured on the server.
            </p>
            <a className="btn btn-ghost gate-cta" href="/">
              Back to the demo
            </a>
          </>
        )}
      </div>
    </section>
  );
}
