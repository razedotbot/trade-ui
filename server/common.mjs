/** What every module of this server shares. */
import { paced } from "./pace.mjs";

/** An error the browser is told about: `code` for the page, `status` for HTTP.
 *  Any other error is logged here and answered as a plain 500 (api.mjs). */
export class AppError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** A label or a name as kept: no control characters, at most `max` long, null when empty. */
export function cleanText(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return s || null;
}

/**
 * Ask a Raze router, with the key: a GET, or a POST of `body`. → its status and
 * its JSON (null when it sent none). One that does not answer is status 0,
 * `timedOut` when it was only too slow. Over the key's rate it waits its turn,
 * with its `rank` (pace.mjs): 3, a trade, unless told. `signal`: whoever asked
 * is gone, it leaves the queue unasked.
 *
 * @param {string} url
 * @param {{ apiKey?: string, body?: object | null, timeoutMs?: number, rank?: number, signal?: AbortSignal, fetch?: typeof fetch }} [opts]
 * @returns {Promise<{ status: number, j: any, timedOut?: boolean }>}
 */
export async function askRouter(url, { apiKey, body, timeoutMs = 15_000, rank = 3, signal, fetch: doFetch = fetch } = {}) {
  const headers = { accept: "application/json" };
  if (body) headers["content-type"] = "application/json";
  if (apiKey) headers["x-api-key"] = apiKey;
  let r;
  try {
    r = await paced(() => doFetch(url, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      // A redirect would carry the key and the body elsewhere.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    }), { rank, signal });
  } catch (e) {
    return { status: 0, j: null, timedOut: e instanceof Error && e.name === "TimeoutError" };
  }
  let j = null;
  try {
    j = JSON.parse(await r.text());
  } catch {
    /* no JSON: the caller says what was missing */
  }
  return { status: r.status, j };
}
