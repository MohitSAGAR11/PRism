const STEPS = [
  {
    name: "Find",
    body:
      "The first model reads the change with the full file around it, and must show how each bug would actually fail. " +
      "“An empty order makes total() divide by zero” qualifies. “Consider extracting this method” doesn’t, so it is never raised.",
  },
  {
    name: "Refute",
    body:
      "Each finding goes to the second model with one instruction: assume this is wrong, and find the code that proves it. " +
      "If it can’t be sure the bug is real, the finding is dropped.",
  },
  {
    name: "Post what survives",
    body:
      "What’s left becomes a comment on the exact line, often with a suggested fix. " +
      "PRism recognizes its own comments even when lines move, so your next push doesn’t bring them back.",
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
      </div>
    </section>
  );
}
