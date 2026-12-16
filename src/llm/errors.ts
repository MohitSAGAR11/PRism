/** Every model call in a review failed, so there is nothing to report. */
export class ModelUnavailableError extends Error {
  constructor(readonly detail: string) {
    super(`every model call failed: ${detail}`);
    this.name = "ModelUnavailableError";
  }
}

/**
 * A provider error in words its owner can act on. The OpenAI SDK starts its
 * messages with the HTTP status. The raw text can hold URLs or account details,
 * so it is never part of the answer: this is shown on public pull requests.
 */
export function describeModelError(raw: string): string {
  const status = /^(\d{3})\b/.exec(raw.trim())?.[1];
  if (status === "401" || status === "403") return "the model provider rejected the API key.";
  if (status === "402" || /insufficient_quota|insufficient credits/i.test(raw)) return "the model provider account is out of credits.";
  if (status === "404") return "the model provider does not have that model, or the URL is wrong.";
  if (status === "429") return "the model provider is rate limiting this key.";
  if (status?.startsWith("5")) return "the model provider is having an outage.";
  if (/context.{0,10}length|maximum context/i.test(raw)) return "the change is too large for that model's context window.";
  if (/schema-valid JSON/i.test(raw)) return "the model did not return the structured answer PRism needs. Try another model.";
  if (/timed? ?out|abort/i.test(raw)) return "the model took too long to answer.";
  if (/connection error|fetch failed|ENOTFOUND|ECONNREFUSED|not a public address/i.test(raw)) return "the model provider could not be reached.";
  return "the model call failed.";
}
