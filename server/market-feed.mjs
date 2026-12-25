/**
 * The market feed the server watches for orders and alerts: one WebSocket to
 * the Raze API (`${RAZE_API_BASE}/ws`, the key in a header), with a `token`
 * subscription per (chain, token) someone holds. Each frame of that channel
 * (the snapshot on subscribe, then a `tick` after each trade) becomes a
 * `tick` event: `{ chain, token, priceUsd, marketCapUsd, time }`, USD.
 *
 * Push only: nothing here polls. A dropped socket reconnects (1 s doubling to
 * 30 s) and subscribes again; so does one that stays open but silent (no
 * frame, not even the pong of the feed's ping, for two ping periods), and each subscription answers with a fresh
 * snapshot, which fills the gap. While the socket is down the feed knows no
 * price at all: `last` is forgotten when it drops, so nothing is judged on a
 * price from before (the snapshot of the next connection fills it again).
 */
import { EventEmitter } from "node:events";
import { AppError } from "./common.mjs";

/** The API allows 200 subscriptions per socket. */
export const MAX_FEED_TOKENS = 195;
const PING_MS = 20_000;

export class FeedError extends AppError {
  constructor(code, message, status = 409) {
    super(code, message, status);
  }
}

/** The key the feed and its users name a token by (EVM addresses lowercase). */
export function tokenKey(chain, token) {
  return `${chain}:${chain === "sol" ? token : String(token).toLowerCase()}`;
}

const finite = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/**
 * @param {{ apiBase: string, apiKey: string }} config
 * @param {{ WebSocket?: any, log?: (m: string) => void, pingMs?: number }} [deps]
 */
export function createMarketFeed(config, deps = {}) {
  const Socket = deps.WebSocket ?? globalThis.WebSocket;
  const pingMs = deps.pingMs ?? PING_MS;
  const log = deps.log ?? ((m) => console.log(`[trade-ui] ${m}`));
  const events = new EventEmitter();
  events.setMaxListeners(50);
  /** key → { chain, token, refs } */
  const held = new Map();
  /** The latest tick of each held token. */
  const last = new Map();
  let ws = null;
  let state = "idle";
  let attempts = 0;
  let retryTimer = null;
  let pingTimer = null;
  /** When the current socket last sent anything (its pong included). */
  let heardAt = 0;

  const setState = (s) => {
    if (s === state) return;
    state = s;
    events.emit("state", s);
  };

  const wsUrl = () => {
    const u = new URL(config.apiBase);
    u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
    u.pathname = `${u.pathname.replace(/\/+$/, "")}/ws`;
    u.search = "";
    return u.toString();
  };

  function send(op) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(op));
  }

  const subscribe = (key, h) => send({ op: "subscribe", id: key, channel: "token", chain: h.chain, token: h.token });

  function open() {
    if (ws || retryTimer || held.size === 0) return;
    if (!config.apiKey || !Socket) {
      setState("down");
      return;
    }
    setState("connecting");
    let socket;
    try {
      socket = new Socket(wsUrl(), { headers: { "x-api-key": config.apiKey } });
    } catch {
      scheduleRetry();
      return;
    }
    ws = socket;
    socket.onopen = () => {
      if (ws !== socket) return;
      attempts = 0;
      heardAt = Date.now();
      setState("live");
      for (const [key, h] of held) subscribe(key, h);
      pingTimer = setInterval(() => {
        if (Date.now() - heardAt > 2 * pingMs) {
          log("market feed: no answer to two pings, reconnecting");
          try { socket.close(); } catch { /* ignore */ }
          gone();
          return;
        }
        send({ op: "ping" });
      }, pingMs);
      pingTimer.unref?.();
    };
    socket.onmessage = (ev) => {
      if (ws !== socket) return;
      heardAt = Date.now();
      let f;
      try {
        f = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      onFrame(f);
    };
    const gone = () => {
      if (ws !== socket) return;
      ws = null;
      last.clear();
      clearInterval(pingTimer);
      pingTimer = null;
      if (held.size === 0) {
        setState("idle");
        return;
      }
      scheduleRetry();
    };
    socket.onclose = gone;
    socket.onerror = () => {
      try { socket.close(); } catch { /* ignore */ }
      gone();
    };
  }

  function scheduleRetry() {
    setState("down");
    if (retryTimer || held.size === 0) return;
    attempts += 1;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempts - 1, 5));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, delay);
    retryTimer.unref?.();
  }

  function close() {
    clearTimeout(retryTimer);
    retryTimer = null;
    clearInterval(pingTimer);
    pingTimer = null;
    const s = ws;
    ws = null;
    last.clear();
    try { s?.close(); } catch { /* ignore */ }
    setState("idle");
  }

  function onFrame(f) {
    if (!f || typeof f !== "object") return;
    if (f.type === "error") {
      log(`market feed: ${f.id || "socket"}: ${f.error?.code ?? "error"} ${f.error?.message ?? ""}`.trim());
      return;
    }
    if (f.channel !== "token" || (f.type !== "snapshot" && f.type !== "tick")) return;
    const h = held.get(String(f.id || ""));
    if (!h || !f.data || typeof f.data !== "object") return;
    const tick = {
      chain: h.chain,
      token: h.token,
      key: tokenKey(h.chain, h.token),
      priceUsd: finite(f.data.priceUsd),
      marketCapUsd: finite(f.data.marketCapUsd),
      time: typeof f.data.time === "number" ? f.data.time : Date.now(),
      kind: f.type,
    };
    if (tick.priceUsd == null && tick.marketCapUsd == null) return;
    last.set(tick.key, tick);
    events.emit("tick", tick);
  }

  return {
    /**
     * Watch (chain, token) until the returned function is called. Throws a
     * FeedError past MAX_FEED_TOKENS distinct tokens.
     */
    retain(chain, token) {
      const key = tokenKey(chain, token);
      let h = held.get(key);
      if (!h) {
        if (held.size >= MAX_FEED_TOKENS) {
          throw new FeedError("too_many_tokens", `Orders and alerts can watch at most ${MAX_FEED_TOKENS} tokens at once`);
        }
        h = { chain, token: chain === "sol" ? token : String(token).toLowerCase(), refs: 0 };
        held.set(key, h);
        if (ws && ws.readyState === 1) subscribe(key, h);
        else open();
      }
      h.refs += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        h.refs -= 1;
        if (h.refs > 0) return;
        held.delete(key);
        last.delete(key);
        send({ op: "unsubscribe", id: key });
        if (held.size === 0) close();
      };
    },

    /** The latest tick of a held token on the current connection, or null. */
    last(chain, token) {
      return last.get(tokenKey(chain, token)) ?? null;
    },

    on(event, fn) {
      events.on(event, fn);
      return () => events.off(event, fn);
    },

    get state() {
      return state;
    },

    get size() {
      return held.size;
    },

    /** Close the socket (it opens again when something is retained). */
    close,
  };
}
