/**
 * A fetch that aborts when `signal` does, on top of any signal the caller
 * passes. Handing this to Octokit and the OpenAI client means aborting one
 * controller stops every request a job makes, so a superseded or timed-out
 * review stops spending immediately.
 */
export function boundFetch(signal: AbortSignal): typeof fetch {
  return (input, init) =>
    fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
}
