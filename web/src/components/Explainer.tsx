const STEPS = [
  {
    name: "Find",
    body:
      "Pass 1 reads the diff with the full file around it and must attach a concrete failing input to every finding. " +
      "“orders=[] makes total() divide by zero” qualifies. “Consider extracting this method” cannot, so it never gets raised.",
  },
  {
    name: "Refute",
    body:
      "Each candidate goes to a second model, from a different provider by default, with one instruction: assume the finding is wrong " +
      "and find the guard, type, or caller that proves it. If the verifier is unsure, the finding is dropped.",
  },
  {
    name: "Post what survives",
    body:
      "Survivors become inline comments on their line, or a summary entry when the line sits outside the diff. " +
      "Fingerprints are keyed on the line's content, not its number, so a later push does not repeat a comment.",
  },
];

export function HowItWorks() {
  return (
    <section className="section how" id="how" aria-labelledby="how-title">
      <div className="wrap">
        <h2 id="how-title" className="section-title serif" data-reveal>
          Two passes, and the second one is hostile.
        </h2>
        <ol className="passes" data-reveal>
          {STEPS.map((s) => (
            <li key={s.name} className="pass">
              <span className="pass-node" aria-hidden="true" />
              <h3 className="pass-name serif">{s.name}</h3>
              <p className="pass-body">{s.body}</p>
            </li>
          ))}
        </ol>
        <p className="how-note" data-reveal>
          This page is a read-only dry run: it reads public pull requests through the GitHub API and never writes to them.
          Diffs are capped at the demo&apos;s size limit; an installed PRism has no such cap.
        </p>
      </div>
    </section>
  );
}
