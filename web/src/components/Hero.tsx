import { Eclipse } from "./Eclipse";
import { InstallLink } from "./InstallLink";

export function Hero({ installUrl, onWatch }: { installUrl: string | null; onWatch: () => void }) {
  return (
    <section className="hero" id="top" aria-labelledby="hero-title">
      <Eclipse />
      <div className="hero-copy wrap">
        <h1 id="hero-title" className="hero-title serif">
          A code reviewer that argues with itself.
        </h1>
        <p className="hero-lede">
          Install PRism on GitHub and add your own API key. On every pull request, one model looks for bugs, a second tries
          to prove it wrong, and only what survives is posted.
        </p>
        <div className="hero-actions">
          <InstallLink installUrl={installUrl} />
          <button type="button" className="btn btn-large" onClick={onWatch}>
            Watch it work
          </button>
        </div>
        <p className="hero-note">Free to install. Works with OpenRouter, OpenAI, Groq and any OpenAI-compatible API.</p>
      </div>
    </section>
  );
}
