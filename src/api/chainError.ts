import { CHAINS, getActiveChain } from "../lib/chains";

/**
 * Map a data-fetch error to a user-facing string.
 *
 * A timeout and a chain the API does not serve (yet) read as such; every
 * other error keeps its real message so genuine failures stay debuggable.
 */
const ABORT_MSG_RE = /abort|timed out|TimeoutError/i;

export function friendlyFetchError(e: unknown): string {
  const code =
    e && typeof e === "object" && "code" in e
      ? String((e as { code?: unknown }).code ?? "")
      : "";
  const msg = e instanceof Error ? e.message : String(e);
  if (code === "upstream_timeout" || ABORT_MSG_RE.test(msg) || /^upstream_50[234]$/i.test(code)) {
    return "The Raze API timed out — retrying";
  }
  if (code === "not_served_on_chain") {
    return `The Raze API does not serve this on ${CHAINS[getActiveChain()].name} yet`;
  }
  return msg;
}
