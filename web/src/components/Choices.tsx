const CHOICES = [
  {
    name: "Your key",
    body:
      "Use OpenRouter, OpenAI, Groq, Together, or any public address that speaks the OpenAI chat completions API. " +
      "Your provider bills you directly. PRism is free and takes no cut.",
  },
  {
    name: "Your models",
    body:
      "Pick any two your key can use. Two different ones work best, because they don’t share blind spots. " +
      "Free models count: the review above cost $0.00.",
  },
  {
    name: "Your rules",
    body:
      "Write rules for each repository in plain English, or let PRism learn them from your last ten merged pull requests. " +
      "You can also borrow the rules of another repository, such as your team’s standards.",
  },
] as const;

export function Choices() {
  return (
    <section className="section choices" aria-labelledby="choices-title">
      <div className="wrap choices-grid">
        <h2 id="choices-title" className="section-title serif" data-reveal>
          You decide who reviews your code, and how.
        </h2>
        <dl className="choice-list" data-reveal>
          {CHOICES.map((c) => (
            <div key={c.name} className="choice">
              <dt className="serif">{c.name}</dt>
              <dd>{c.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
