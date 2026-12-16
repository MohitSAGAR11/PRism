import type { ReactNode } from "react";

const QUESTIONS: ReadonlyArray<{ q: string; a: ReactNode }> = [
  {
    q: "What does it cost?",
    a: "PRism is free. You pay your model provider for what each review uses. A recorded review of a three-file pull request cost $0.006, and free models cost nothing.",
  },
  {
    q: "Can I really run it on free models?",
    a: "Yes, for light use. OpenRouter gives an account without credits 50 free requests a day, which covers about ten small reviews. When they run out, PRism says so on the pull request.",
  },
  {
    q: "What happens if I install it and don’t add a key?",
    a: "Nothing is reviewed and nothing is charged. PRism leaves one comment on your next pull request with a link to add the key.",
  },
  {
    q: "What if it finds nothing?",
    a: "It posts a short summary and no inline comments. For most pull requests, that is the right answer.",
  },
  {
    q: "Will it miss bugs?",
    a: "Yes, sometimes. It is built to avoid false alarms, so it drops anything the second model can argue away. Treat it as an extra reviewer, not a replacement for one.",
  },
  {
    q: "How soon does the review appear?",
    a: "Usually within a few minutes. The server sleeps when nobody is using it, so the first review after a quiet spell takes longer. GitHub is asked to resend anything it missed.",
  },
  {
    q: "Is there a limit?",
    a: "Up to 100 reviews a day for each account that installs it, plus whatever limits your provider sets.",
  },
];

export function Faq() {
  return (
    <section className="section faq" id="faq" aria-labelledby="faq-title">
      <div className="wrap faq-grid">
        <h2 id="faq-title" className="section-title serif" data-reveal>
          Before you install
        </h2>
        <div className="faq-list" data-reveal>
          {QUESTIONS.map((item) => (
            <details key={item.q} className="faq-item">
              <summary>
                {item.q}
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
