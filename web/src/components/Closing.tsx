import { LOGIN_URL, type AuthState } from "../auth";
import GradientASCII from "../vendor/GradientASCII";
import { InstallLink } from "./InstallLink";

/** The close, lit from below by a low corona. */
export function Closing({ auth, installUrl }: { auth: AuthState; installUrl: string | null }) {
  return (
    <section className="section closing" aria-labelledby="closing-title">
      <div className="closing-glow" aria-hidden="true">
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
      <div className="wrap closing-copy" data-reveal>
        <h2 id="closing-title" className="closing-title serif">
          Let it argue before it comments.
        </h2>
        <div className="closing-actions">
          <InstallLink installUrl={installUrl} />
          {auth.status === "signed-in" && <a href="/setup">Open your settings</a>}
          {auth.status === "signed-out" && <a href={LOGIN_URL}>Already installed? Sign in</a>}
        </div>
      </div>
    </section>
  );
}
