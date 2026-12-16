const FACTS = [
  {
    name: "It only comments.",
    body: "It never approves, blocks, merges or runs your code. GitHub gives it read-only access to your files.",
  },
  {
    name: "Your key is locked away.",
    body:
      "It is encrypted with AES-256-GCM before it is stored, never shown again, and sent only to the provider you chose.",
  },
  {
    name: "Your code isn’t kept.",
    body:
      "PRism reads it from GitHub for one review and sends it to your provider, whose own privacy terms apply. " +
      "It stores your settings and rules, not your files.",
  },
  {
    name: "Uninstalling clears it.",
    body: "Remove PRism in GitHub’s settings, and your key, settings and rules are deleted.",
  },
] as const;

const SOURCE_URL = "https://github.com/MohitSAGAR11/PRism";

export function Safety() {
  return (
    <section className="section safety" id="safety" aria-labelledby="safety-title">
      <div className="wrap">
        <h2 id="safety-title" className="section-title serif" data-reveal>
          What it can touch, and what it can’t.
        </h2>
        <ul className="facts" data-reveal>
          {FACTS.map((f) => (
            <li key={f.name} className="fact">
              <h3>{f.name}</h3>
              <p>{f.body}</p>
            </li>
          ))}
        </ul>
        <p className="safety-source" data-reveal>
          You don’t have to take our word for it:{" "}
          <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
            the source code is public
          </a>
          , and you can{" "}
          <a href={`${SOURCE_URL}#host-your-own`} target="_blank" rel="noopener noreferrer">
            run your own copy
          </a>
          .
        </p>
      </div>
    </section>
  );
}
