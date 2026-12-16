/**
 * A fetch that aborts when `signal` does, on top of any signal the caller
 * passes. Handing this to Octokit and the OpenAI client means aborting one
 * controller stops every request a job makes, so a superseded or timed-out
 * review stops spending immediately.
 */
export function boundFetch(signal: AbortSignal, base?: typeof fetch): typeof fetch {
  return (input, init) =>
    // Read the global at call time when no base is given, so tests can stub it.
    (base ?? fetch)(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
}
