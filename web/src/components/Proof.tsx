/**
 * A real review, quoted from GitHub: the comment PRism posted and the finding
 * it dropped. From pull request #4 of the December 2026 field test, whose bugs
 * were planted; see TEST-RESULTS.md. Sentences are left out, none are changed.
 */
const LINES = [
  { n: 31, code: "export function longest(names: string[]): number {" },
  { n: 32, code: "  let n = 0;" },
  { n: 33, code: "  for (let i = 0; i <= names.length; i += 1) n = Math.max(n, names[i]!.length);" },
] as const;
const TARGET_LINE = 33;
const AFTER = [
  { n: 34, code: "  return n;" },
  { n: 35, code: "}" },
] as const;

const REPORT_URL = "https://github.com/MohitSAGAR11/PRism/blob/main/TEST-RESULTS.md";

function CodeLines({ lines }: { lines: ReadonlyArray<{ n: number; code: string }> }) {
  return (
    <div className="diff-scroll" tabIndex={0} role="group" aria-label={`Lines ${lines[0]?.n} to ${lines.at(-1)?.n}`}>
      <table className="diff-table">
        <tbody>
          {lines.map((l) => (
            <tr key={l.n} className="diff-row" data-kind="add" data-target={l.n === TARGET_LINE || undefined}>
              <td className="diff-num">{l.n}</td>
              <td className="diff-sign" aria-hidden="true">
                +
              </td>
              <td className="diff-code">
                <code>{l.code}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Posted() {
  return (
    <figure className="proof-posted card">
      <figcaption className="proof-file mono">src/prices.ts</figcaption>
      <CodeLines lines={LINES} />
      <div className="proof-comment">
        <p className="proof-author">
          <strong>prismai-bot</strong> <span className="proof-bot">bot</span>
        </p>
        <p className="proof-claim">
          <code>longest</code> iterates one past the end of the array and crashes
        </p>
        <p>
          The loop condition is <code>i &lt;= names.length</code>, so on the final iteration <code>names[i]</code> is{" "}
          <code>undefined</code> and <code>names[i]!.length</code> throws a TypeError.
        </p>
        <p>
          <strong>Fails when:</strong> Calling <code>longest([&quot;a&quot;, &quot;bc&quot;])</code> throws{" "}
          <code>TypeError: Cannot read properties of undefined (reading &apos;length&apos;)</code> when i reaches 2.
        </p>
        <div className="suggestion">
          <span className="suggestion-label">Suggested change</span>
          <pre tabIndex={0} aria-label="Suggested change">
            <code>{"for (let i = 0; i < names.length; i += 1) n = Math.max(n, names[i]!.length);"}</code>
          </pre>
        </div>
      </div>
      <CodeLines lines={AFTER} />
    </figure>
  );
}

function Dropped() {
  return (
    <div className="proof-dropped">
      <h3 className="proof-sub serif">And this it kept to itself.</h3>
      <p className="proof-struck">
        <s>
          <code>maxPrice</code> returns -Infinity for an empty array
        </s>
      </p>
      <p>
        The first model was 85% sure. The second one checked the code and disagreed, so nobody on the pull request was
        interrupted:
      </p>
      <blockquote className="proof-quote">
        “…a defined numeric result for an empty input rather than an unhandled failure.”
      </blockquote>
      <p>Every finding it drops is listed, with the reason, folded away in the review summary.</p>
      <p className="proof-source">
        From our own test: a pull request with two planted bugs. It found both, using two free models.{" "}
        <a href={REPORT_URL} target="_blank" rel="noopener noreferrer">
          Read the full test report
        </a>
      </p>
    </div>
  );
}

export function Proof() {
  return (
    <section className="section proof" id="proof" aria-labelledby="proof-title">
      <div className="wrap">
        <h2 id="proof-title" className="section-title serif" data-reveal>
          This is what lands on your pull request.
        </h2>
        <div className="proof-grid">
          <div data-reveal>
            <Posted />
          </div>
          <div data-reveal>
            <Dropped />
          </div>
        </div>
      </div>
    </section>
  );
}
