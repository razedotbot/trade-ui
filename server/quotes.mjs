/**
 * Quotes, kept by the server.
 *
 * `GET /api/swap/quote` asks the router and keeps its answer for a minute
 * under a random token, which goes back to the browser with the quote. To
 * trade it the browser sends the token, nothing else: the swap is built from
 * the quote exactly as the router gave it, so nothing the browser sends can
 * change the route, the amounts or the minimum it must receive. The slippage
 * a quote may ask for is capped (SWAP_MAX_SLIPPAGE_BPS, default 50 %).
 *
 * `GET /api/swap/quote/stream` keeps the same question open: the router sends
 * a new quote when the price moves, billed by the minute and not by the quote.
 */
import crypto from "node:crypto";
import { AppError } from "./common.mjs";
import { isSolanaAddress } from "./keys.mjs";
import { leaving, paced, quoteRank } from "./pace.mjs";

/** Venue labels as `GET /venues` spells them ("Raydium AMM V4", "SolFi V2"). */
const DEX_RE = /^[A-Za-z0-9 ._-]{1,40}$/;
const U64_MAX = (1n << 64n) - 1n;
const TTL_MS = 60_000;
const MAX_KEPT = 2000;
const SILENCE_MS = 15_000;

/** The JSON frames of the router's event stream. */
async function* frames(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const data = buffer.slice(0, end).split("\n").find((line) => line.startsWith("data:"));
      buffer = buffer.slice(end + 2);
      if (data) yield JSON.parse(data.slice(5));
    }
  }
}

export class QuoteError extends AppError {
  constructor(status, code, message) {
    super(code, message, status);
  }
}

/**
 * The quote parameters forwarded to the router's `GET /quote`, in a fixed
 * order; anything else is dropped. Throws a QuoteError (400) on a bad one.
 */
export function quoteQuery(sp, { maxSlippageBps = 5000 } = {}) {
  const bad = (m) => new QuoteError(400, "bad_request", m);
  const inputMint = sp.get("inputMint") || "";
  const outputMint = sp.get("outputMint") || "";
  const amount = sp.get("amount") || "";
  if (!isSolanaAddress(inputMint) || !isSolanaAddress(outputMint)) throw bad("bad mint");
  if (inputMint === outputMint) throw bad("input and output are the same token");
  if (!/^[1-9][0-9]{0,19}$/.test(amount) || BigInt(amount) > U64_MAX) throw bad("bad amount");
  const q = new URLSearchParams({ inputMint, outputMint, amount });
  const mode = sp.get("swapMode");
  if (mode != null && mode !== "") {
    if (mode !== "ExactIn" && mode !== "ExactOut") throw bad("bad swapMode");
    q.set("swapMode", mode);
  }
  const slip = sp.get("slippageBps");
  if (slip != null && slip !== "") {
    if (!/^[0-9]{1,5}$/.test(slip) || Number(slip) > 10_000) throw bad("bad slippageBps");
    if (Number(slip) > maxSlippageBps) {
      throw new QuoteError(400, "slippage_cap", `Slippage above ${maxSlippageBps / 100}% is off on this Trade UI (SWAP_MAX_SLIPPAGE_BPS)`);
    }
    q.set("slippageBps", String(Number(slip)));
  }
  const ex = sp.get("excludeDexes");
  if (ex) {
    const list = ex.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length > 40 || !list.every((d) => DEX_RE.test(d))) throw bad("bad excludeDexes");
    if (list.length) q.set("excludeDexes", list.join(","));
  }
  const hops = sp.get("maxHops");
  if (hops != null && hops !== "") {
    if (!/^[1-4]$/.test(hops)) throw bad("bad maxHops");
    q.set("maxHops", hops);
  }
  return q.toString();
}

/** The quotes handed out, by token, for a minute. */
export class QuoteBook {
  #kept = new Map();
  #now;

  constructor({ now = Date.now } = {}) {
    this.#now = now;
  }

  put(quote) {
    const token = crypto.randomBytes(16).toString("base64url");
    this.#kept.set(token, { quote, at: this.#now() });
    while (this.#kept.size > MAX_KEPT) this.#kept.delete(this.#kept.keys().next().value);
    return token;
  }

  /** The router's quote behind `token`, or null when unknown or expired. */
  get(token) {
    if (typeof token !== "string" || token.length > 64) return null;
    const hit = this.#kept.get(token);
    if (!hit) return null;
    if (this.#now() - hit.at > TTL_MS) {
      this.#kept.delete(token);
      return null;
    }
    return hit.quote;
  }

  clear() {
    this.#kept.clear();
  }
}

/**
 * @param {{ routerBase: string, apiKey: string, maxSlippageBps: number }} config
 * @param {{ fetch?: typeof fetch, book?: QuoteBook }} [deps]
 */
export function createQuotes(config, deps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const book = deps.book ?? new QuoteBook();

  const headers = { accept: "application/json" };
  if (config.apiKey) headers["x-api-key"] = config.apiKey;
  const unreachable = { status: 502, body: { error: "upstream_unavailable", reason: "router unreachable" } };
  const ask = (searchParams) => quoteQuery(searchParams, { maxSlippageBps: config.maxSlippageBps });
  const keep = (quote) => ({ ...quote, quoteToken: book.put(quote) });

  /** The router's JSON answer as `{ status, body }`; a quote is kept. */
  async function answer(r) {
    const text = await r.text();
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      return { status: r.status >= 400 ? r.status : 502, body: { error: "upstream_unavailable", reason: `router answered ${r.status}` } };
    }
    if (r.status === 401 || r.status === 403) {
      return { status: 502, body: { error: "upstream_unauthorized", reason: "the router refused the API key: check RAZE_API_KEY" } };
    }
    if (r.status !== 200 || !j || typeof j !== "object" || !("outAmount" in j)) {
      return { status: r.status === 200 ? 502 : r.status, body: j };
    }
    return { status: 200, body: keep(j) };
  }

  return {
    book,

    /** → router `GET /quote`. Resolves `{ status, body }` to send as JSON on
     *  `res`: once that is closed, a quote still in the queue is not asked. */
    async quote(searchParams, res) {
      const query = ask(searchParams);
      let r;
      try {
        r = await paced(() => doFetch(`${config.routerBase}/quote?chain=sol&${query}`, {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        }), { rank: quoteRank(searchParams, res), signal: leaving(res) });
      } catch {
        return unreachable;
      }
      return answer(r);
    },

    /**
     * → router `GET /quote/stream`. Writes to `res`, until either side closes,
     * an event per answer: `quote`, or `no_quote` with `{ status, body }`.
     * Resolves `{ status, body }` to send as JSON when the stream did not open.
     */
    async stream(searchParams, res) {
      const query = ask(searchParams);
      const pace = /^[0-9]{1,4}$/.test(searchParams.get("minIntervalMs") || "") ? `&minIntervalMs=${searchParams.get("minIntervalMs")}` : "";
      const ctl = new AbortController();
      res.once("close", () => ctl.abort());
      // The router repeats an unchanged quote every 5 s: silence is a dead link.
      let silence;
      const heard = () => {
        clearTimeout(silence);
        silence = setTimeout(() => ctl.abort(), SILENCE_MS);
      };
      try {
        const r = await paced(() => {
          heard();
          return doFetch(`${config.routerBase}/quote/stream?chain=sol&${query}${pace}`, {
            headers: { ...headers, accept: "text/event-stream" },
            redirect: "error",
            signal: ctl.signal,
          });
        }, { rank: 1, signal: ctl.signal });
        if (!String(r.headers.get("content-type")).startsWith("text/event-stream")) return await answer(r);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
          "x-content-type-options": "nosniff",
        });
        for await (const { op, status, data } of frames(r.body)) {
          heard();
          if (op === "quote") res.write(`event: quote\ndata: ${JSON.stringify(keep(data))}\n\n`);
          else if (op === "no_quote") res.write(`event: no_quote\ndata: ${JSON.stringify({ status, body: data })}\n\n`);
        }
      } catch {
        if (!res.headersSent) return res.destroyed ? null : unreachable;
      } finally {
        clearTimeout(silence);
      }
      res.end();
      return null;
    },
  };
}
