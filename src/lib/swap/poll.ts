/**
 * The routers have no push stream for quotes, so the quote hooks poll REST:
 * `fetchOnce` now and every `everyMs` after, never two at once, a request
 * still out after 10 s aborted. `fetchOnce` gets the request's signal and
 * whether the loop has stopped (a stopped loop applies nothing), and handles
 * its own errors. Returns the function that stops the loop.
 */
const QUOTE_TIMEOUT_MS = 10_000;

export function pollQuotes(
  fetchOnce: (signal: AbortSignal, stopped: () => boolean) => Promise<void>,
  everyMs: number,
): () => void {
  let stopped = false;
  let inFlight: AbortController | null = null;
  const once = async () => {
    if (stopped || inFlight) return;
    const ctl = new AbortController();
    inFlight = ctl;
    const timeout = setTimeout(() => ctl.abort(), QUOTE_TIMEOUT_MS);
    try {
      await fetchOnce(ctl.signal, () => stopped);
    } catch {
      /* fetchOnce reports its own errors */
    } finally {
      clearTimeout(timeout);
      if (inFlight === ctl) inFlight = null;
    }
  };
  void once();
  const timer = setInterval(once, everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
    inFlight?.abort();
  };
}
