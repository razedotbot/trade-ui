/**
 * Demo mode (TRADE_UI_DEMO=1): every screen with live data, nothing that
 * trades, signs, holds a wallet, places an order or launches.
 *
 *   - No vault, no password, no lock screen: the auth status says "demo" and
 *     the browser shows the app at once.
 *   - The routes of server/api.mjs and server/automation.mjs answer with empty
 *     lists (wallets, orders, alerts), a fixed list of public wallets for the
 *     tracker (TRADE_UI_DEMO_TRACKED), the launch catalog read-only, and a 403
 *     `demo` for everything else: swaps, quotes, wallets, orders, alerts,
 *     launches, the RPC proxies.
 *   - The Raze API key stays on this server, as always, and the proxies carry
 *     only what the UI reads: GET on the API paths it uses, the WebSocket
 *     channels it subscribes to. So that the demo is no free API, a call is
 *     no better than browsing: it needs the short-lived cookie the demo's
 *     page sets (signed, bound to the visitor's address), comes from the
 *     page's own origin, and counts against a limit per visitor (an IPv6
 *     /64 is one visitor, the /64s of a /48 share ten times that) sized for one person clicking around, and against
 *     a ceiling for all visitors together. Only the page sets the cookie;
 *     the page's calls renew it. A WebSocket closes when its session ends,
 *     carries at most what the busiest page subscribes to (for all of the
 *     visitor's sockets together), and the `wallet` channel only for the
 *     tracker's wallets.
 */
import crypto from "node:crypto";
import net from "node:net";
import { clientAddress } from "./auth.mjs";
import { sendError, sendJson } from "./api.mjs";

const DEMO_MESSAGE = "This is the Trade UI demo: trading, wallets, orders and launches are off. Download Trade UI to trade with your own wallets.";

/** The API paths the UI reads (first segment after /api/raze/). */
const API_PATHS = new Set([
  "chains", "prices", "tokens", "search", "trending", "launchpad", "wallets", "media", "stream", "holdings", "trades", "candles", "pools",
]);
/** The WebSocket channels the UI subscribes to (src/api/websocket.ts). */
const WS_CHANNELS = new Set(["trades", "candles", "token", "launchpad", "prices", "wallet", "holders", "traders", "trending"]);
const WS_OPS = new Set(["subscribe", "unsubscribe", "ping", "pong"]);

/**
 * A token bucket per key: `rate` a second, up to `burst`. At most `max`
 * keys: a full bucket is the same as none, so those go first; when every
 * key is in use, a new one is refused.
 */
export function buckets(rate, burst, { max = 50_000, now = Date.now } = {}) {
  const map = new Map();
  const fullAfterMs = (burst / rate) * 1000;
  let swept = 0;
  const sweep = (t) => {
    for (const [k, b] of map) if (t - b.at >= fullAfterMs) map.delete(k);
  };
  setInterval(() => sweep(now()), 60_000).unref();
  const take = (key, cost = 1) => {
    const t = now();
    let b = map.get(key);
    if (!b) {
      if (map.size >= max && t - swept >= 1000) {
        swept = t;
        sweep(t);
      }
      if (map.size >= max) return false;
      b = { tokens: burst, at: t };
      map.set(key, b);
    }
    b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * rate);
    b.at = t;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  };
  /** Whether `take(key, cost)` would pass, without taking or adding the key. */
  take.can = (key, cost = 1) => {
    const b = map.get(key);
    if (!b) return cost <= burst;
    return Math.min(burst, b.tokens + ((now() - b.at) / 1000) * rate) >= cost;
  };
  return Object.defineProperty(take, "size", { get: () => map.size });
}

/** An IPv6 address's first `n` groups (`::` expanded), or null for anything else. */
function ipv6Prefix(address, n) {
  let a = String(address || "").trim();
  if (a.startsWith("::ffff:") && net.isIPv4(a.slice(7))) return null;
  if (!net.isIPv6(a)) return null;
  a = a.split("%")[0];
  let groups;
  if (a.includes("::")) {
    const [head, tail] = a.split("::");
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    // An IPv4 tail (::1.2.3.4) is two groups.
    const tn = t.length && t[t.length - 1].includes(".") ? t.length + 1 : t.length;
    groups = [...h, ...Array(8 - h.length - tn).fill("0"), ...t];
  } else {
    groups = a.split(":");
  }
  return groups.slice(0, n).map((g) => parseInt(g, 16).toString(16)).join(":");
}

/**
 * Who counts as one visitor: an IPv4 address, or an IPv6 /64 (one device's
 * or one subscriber's network: rotating addresses inside it does not help).
 */
export function visitorKey(address) {
  const v6 = ipv6Prefix(address, 4);
  if (v6 !== null) return `${v6}::/64`;
  let a = String(address || "").trim();
  if (a.startsWith("::ffff:") && net.isIPv4(a.slice(7))) a = a.slice(7);
  return a || "unknown";
}

/**
 * The network an IPv6 visitor is in, its /48 (null for IPv4): the /64s of
 * one network share a looser limit, so rotating /64s inside it does not
 * multiply the visitor's, while a mobile carrier's devices (each its own /64
 * in a shared range) do not share one visitor's.
 */
export function networkKey(address) {
  const v6 = ipv6Prefix(address, 3);
  return v6 === null ? null : `${v6}::/48`;
}

/**
 * The demo's session cookie: `<expiry>.<signature>`, the signature an HMAC of
 * the expiry and the visitor key, with a secret derived from the server's API
 * key (stable across restarts, never sent anywhere).
 */
function sessions({ apiKey, basePath, secure, ttlMs, now, onIssue }) {
  const secret = crypto.createHash("sha256").update(`trade-ui demo session\0${apiKey || crypto.randomBytes(32).toString("hex")}`).digest();
  const sign = (exp, key) => crypto.createHmac("sha256", secret).update(`${exp}.${key}`).digest("base64url");
  const read = (req) => {
    const raw = String(req.headers.cookie || "");
    for (const part of raw.split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === COOKIE) return v.join("=");
    }
    return null;
  };
  /** The cookie's expiry when it is valid for this visitor, else 0. */
  const expiry = (req, key) => {
    const c = read(req);
    if (!c) return 0;
    const [e, sig] = c.split(".");
    const exp = Number(e);
    if (!Number.isInteger(exp) || exp <= now() || !sig) return 0;
    const want = Buffer.from(sign(exp, key));
    const got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? exp : 0;
  };
  const issue = (res, key) => {
    const exp = now() + ttlMs;
    const cookie = `${COOKIE}=${exp}.${sign(exp, key)}; Path=${basePath || "/"}; Max-Age=${Math.floor(ttlMs / 1000)}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
    if (typeof res.appendHeader === "function") res.appendHeader("set-cookie", cookie);
    else res.setHeader("set-cookie", cookie);
    onIssue(key, exp);
  };
  return {
    /** Valid for this visitor (renewed once past half its life): its expiry, else 0. */
    check(req, res, key) {
      const exp = expiry(req, key);
      if (!exp) return 0;
      if (res && exp - now() < ttlMs / 2) issue(res, key);
      return exp;
    },
    issue,
  };
}
const COOKIE = "tui_demo";

/** A subscription's id as the UI sends it: a string, not empty, not long. */
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 256;

/** Open things per key (sockets, streams), with a ceiling each and in all. */
function counters(perKey, total) {
  const map = new Map();
  let all = 0;
  return {
    take(key) {
      const n = map.get(key) || 0;
      if (n >= perKey || all >= total) return null;
      map.set(key, n + 1);
      all += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        all -= 1;
        const m = (map.get(key) || 1) - 1;
        if (m <= 0) map.delete(key); else map.set(key, m);
      };
    },
    get total() { return all; },
  };
}

/**
 * The fixed wallets of the tracker, `label:chain[|chain…]:address` separated
 * by commas, e.g. `Whale:sol:5Q544…,Base trader:base:0xabc…`.
 */
export function parseDemoTracked(raw) {
  const out = [];
  for (const item of String(raw || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const parts = item.split(":");
    if (parts.length < 3) continue;
    const address = parts.pop().trim();
    const chains = parts.pop().split("|").map((c) => c.trim()).filter(Boolean);
    const label = parts.join(":").trim() || null;
    if (!address || !chains.length) continue;
    const family = /^0x[0-9a-fA-F]{40}$/.test(address) ? "evm" : "sol";
    out.push({
      id: `t_${String(out.length).padStart(16, "0")}`,
      family,
      address: family === "evm" ? address.toLowerCase() : address,
      chains,
      label,
      createdAt: 0,
    });
  }
  return out;
}

/**
 * @param {{
 *   config: any,
 *   version: string,
 *   launch: { catalog: (chain: string) => Promise<any> },
 *   quotes?: {
 *     quote: (params: URLSearchParams) => Promise<{ status: number, body: any }>,
 *     stream: (params: URLSearchParams, res: any) => Promise<{ status: number, body: any } | null>,
 *   },
 *   evm?: {
 *     quote: (params: URLSearchParams) => Promise<{ status: number, body: any }>,
 *     balance: (chain: string, owner: string, token: string) => Promise<any>,
 *   },
 * }} deps
 */
export function createDemo({ config, version, launch, quotes = null, evm = null, now = Date.now }) {
  const limits = config.demoLimits;
  const perVisitor = buckets(limits.rps, limits.burst, { max: limits.visitors, now });
  // An IPv6 network (/48) together: \`limits.network\` times one visitor's.
  const perNetwork = buckets(limits.rps * limits.network, limits.burst * limits.network, { max: limits.visitors, now });
  const everyone = buckets(limits.globalRps, limits.globalBurst, { max: 1, now });
  const sockets = counters(limits.sockets, limits.socketsTotal);
  const networkSockets = counters(limits.sockets * limits.network, limits.socketsTotal);
  const streams = counters(limits.streams, limits.streamsTotal);
  // The demo's own empty event stream (nothing upstream): room for a few tabs
  // and for the stream of the page before, which can take a moment to close.
  const eventStreams = counters(6, limits.socketsTotal);
  // Each visitor's open WebSockets ({ exp, end }) and its subscriptions on them all.
  const live = new Map();
  const subscribed = new Map();
  // Per visitor's group (its /48, or itself), the sockets with subscriptions waiting for room.
  const waiting = new Map();
  const session = sessions({
    apiKey: config.apiKey, basePath: config.basePath, secure: String(config.publicUrl || "").startsWith("https:"),
    ttlMs: limits.sessionMinutes * 60_000, now,
    // A renewed session (a valid cookie, renewed by the page's calls) keeps the visitor's sockets open.
    onIssue: (key, exp) => { for (const s of live.get(key) ?? []) s.exp = Math.max(s.exp, exp); },
  });
  const tracked = parseDemoTracked(config.demoTracked);
  const trackedAddresses = new Set(tracked.map((t) => t.address));
  const catalogs = new Map();

  let refusedLogged = 0;
  setInterval(() => { refusedLogged = 0; }, 60_000).unref();
  const logRefused = (what) => {
    if (refusedLogged++ < 20) console.warn(`[trade-ui] demo refused ${what}`);
  };

  const who = (req) => visitorKey(clientAddress(req));
  const network = (req) => networkKey(clientAddress(req));

  /** From the demo's own page: no other site (Sec-Fetch-Site, Origin). */
  function sameOrigin(req) {
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin") return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host.toLowerCase() === String(req.headers.host || "").toLowerCase();
    } catch {
      return false;
    }
  }

  /**
   * A call through the demo: from its page, with its cookie, within the
   * visitor's limit and everyone's. Answers and returns true when refused.
   */
  function refuse(req, res, cost = 1) {
    if (!sameOrigin(req)) {
      sendError(res, 403, "cross_site", "The demo answers its own page only");
      return true;
    }
    const key = who(req);
    if (!session.check(req, res, key)) {
      sendError(res, 403, "demo_session", "Open the demo page first (its session ended)");
      return true;
    }
    return refuseRate(req, res, cost);
  }

  /**
   * Whether a call has room: everyone's ceiling first, then the visitor's
   * network (IPv6), then the visitor. A visitor or network joins the table
   * of limits only once the ceilings before it have room for the call, and
   * nothing is taken from one when another refuses.
   */
  function rateRoom(req, cost = 1) {
    if (!everyone.can("all", cost)) return 503;
    const net = network(req);
    if (net && !perNetwork.can(net, cost)) return 429;
    if (!perVisitor(who(req), cost)) return 429;
    if (net) perNetwork(net, cost);
    everyone("all", cost);
    return 0;
  }

  /** rateRoom, answered. Returns true when refused. */
  function refuseRate(req, res, cost = 1) {
    const status = rateRoom(req, cost);
    if (status === 503) sendError(res, 503, "busy", "The demo is busy right now: try again in a moment.");
    else if (status) sendError(res, 429, "rate_limited", "Too many requests from your address: slow down a little.");
    return status !== 0;
  }

  /**
   * A page of the demo (a navigation, not a call): the only place a session
   * starts. The page's calls renew it while they come.
   */
  function page(req, res) {
    const dest = req.headers["sec-fetch-dest"];
    const html = dest ? dest === "document" : String(req.headers.accept || "").includes("text/html");
    if (html && (req.method === "GET" || req.method === "HEAD")) session.issue(res, who(req));
  }

  async function catalog(chain) {
    const hit = catalogs.get(chain);
    if (hit && now() - hit.at < 10 * 60_000) return hit.data;
    const data = await launch.catalog(chain);
    catalogs.set(chain, { at: now(), data });
    return data;
  }

  function events(res) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("orders", { orders: [], status: orderStatus() });
    send("alerts", { alerts: [] });
    const beat = setInterval(() => { if (!res.destroyed) res.write(": keep-alive\n\n"); }, 25_000);
    res.once("close", () => clearInterval(beat));
  }

  const orderStatus = () => ({ running: false, feed: "demo", watching: 0, unlocked: false, demo: true });

  /**
   * The routes server/api.mjs and server/automation.mjs would answer.
   * @returns {Promise<boolean>} false when the path is not theirs
   */
  async function api(req, res, pathname) {
    const method = req.method || "GET";
    const ours = pathname.startsWith("/api/auth/") || pathname === "/api/config"
      || pathname === "/api/wallets" || pathname.startsWith("/api/wallets/")
      || pathname.startsWith("/api/swap/quote") || pathname.startsWith("/api/evm/")
      || pathname === "/api/launch" || pathname.startsWith("/api/launch/")
      || pathname === "/api/orders" || pathname.startsWith("/api/orders/")
      || pathname === "/api/alerts" || pathname.startsWith("/api/alerts/")
      || pathname === "/api/tracked" || pathname.startsWith("/api/tracked/")
      || pathname === "/api/automation/events";
    if (!ours) return false;
    const get = method === "GET" || method === "HEAD";
    if (get && pathname === "/api/auth/status") {
      // What the page asks first, and every few minutes: it renews a session
      // the page started, and never starts one (\`session\` says which).
      if (!sameOrigin(req)) return sendError(res, 403, "cross_site", "The demo answers its own page only"), true;
      const key = who(req);
      if (refuseRate(req, res)) return true;
      const exp = session.check(req, null, key);
      if (exp) session.issue(res, key);
      sendJson(res, 200, {
        session: Boolean(exp),
        initialized: true, unlocked: true, recovery: false, apiKeyConfigured: Boolean(config.apiKey),
        retryAfterMs: 0, autoLockMinutes: null, desktop: false, demo: true, version,
      });
      return true;
    }
    if (refuse(req, res)) return true;
    if (get && pathname === "/api/config") {
      sendJson(res, 200, {
        apiBase: "https://api.raze.bot", routerBase: "https://router.raze.bot", routerEvmBase: "https://router.raze.bot",
        rpcHost: null, evmRpcHosts: {}, evmRpcChecks: {}, apiKeyConfigured: true, launchUploads: false,
        vaultFile: null, recoveryKeySet: false, autoLockChoices: [], autoLockMinutes: null, desktop: false, demo: true, version,
      });
      return true;
    }
    // Quotes, so the swap and trade panels show live routes and prices; they
    // count three times against the visitor's limit, and nothing can build them.
    const ask = get && {
      "/api/swap/quote": quotes?.quote,
      "/api/swap/quote/stream": quotes?.stream,
      "/api/evm/quote": evm?.quote,
    }[pathname];
    if (ask) {
      if (refuseRate(req, res, 2)) return true;
      if (ask === quotes?.stream) {
        const release = streams.take(who(req));
        if (!release) return sendError(res, 429, "rate_limited", "Too many open streams from your address."), true;
        res.once("close", release);
      }
      try {
        const out = await ask(new URL(req.url || "/", "http://local").searchParams, res);
        if (out) sendJson(res, out.status, out.body);
      } catch (e) {
        const err = /** @type {any} */ (e);
        if (ask !== evm?.quote && err?.code) sendJson(res, err.status || 400, { error: err.code, reason: err.message });
        else sendError(res, err?.status || 502, err?.code || "upstream", err?.message || "No quote");
      }
      return true;
    }
    // A token's decimals (no owner: no balance), which an EVM quote is sized with.
    if (get && pathname === "/api/evm/balance" && evm) {
      const sp = new URL(req.url || "/", "http://local").searchParams;
      if (!sp.get("owner")) {
        try {
          sendJson(res, 200, await evm.balance(sp.get("chain") || "", "", sp.get("token") || ""));
        } catch (e) {
          const err = /** @type {any} */ (e);
          sendError(res, err?.status || 502, err?.code || "upstream", err?.message || "Not available");
        }
        return true;
      }
    }
    if (get && pathname === "/api/wallets") return sendJson(res, 200, { wallets: [] }), true;
    if (get && pathname === "/api/orders") return sendJson(res, 200, { orders: [], status: orderStatus() }), true;
    if (get && pathname === "/api/alerts") return sendJson(res, 200, { alerts: [] }), true;
    if (get && pathname === "/api/tracked") return sendJson(res, 200, { tracked }), true;
    if (get && pathname === "/api/automation/events") {
      const release = eventStreams.take(who(req));
      if (!release) return sendError(res, 429, "rate_limited", "Too many open streams from your address."), true;
      res.once("close", release);
      events(res);
      return true;
    }
    if (get && pathname === "/api/launch") {
      const chain = new URL(req.url || "/", "http://local").searchParams.get("chain") || "";
      try {
        sendJson(res, 200, { data: await catalog(chain) });
      } catch {
        sendError(res, 502, "upstream", "The launch catalog is not available right now");
      }
      return true;
    }
    sendError(res, 403, "demo", DEMO_MESSAGE);
    return true;
  }

  /**
   * The Next.js proxies a demo serves without a session: GET on the API paths
   * the UI reads, and the router's venue list. Answers (and returns true)
   * when it refuses.
   */
  function refuseProxy(req, res, pathname) {
    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      sendError(res, 403, "demo", DEMO_MESSAGE);
      return true;
    }
    if (pathname === "/api/swap/venues") return refuse(req, res);
    const m = /^\/api\/raze\/([a-z_-]+)(?:\/|$)/.exec(pathname);
    if (!m || !API_PATHS.has(m[1])) {
      logRefused(`GET ${pathname}`);
      sendError(res, 403, "demo", "Not available in the demo");
      return true;
    }
    if (refuse(req, res)) return true;
    if (m[1] === "stream") {
      const release = streams.take(who(req));
      if (!release) {
        sendError(res, 429, "rate_limited", "Too many open streams from your address.");
        return true;
      }
      res.once("close", release);
    }
    return false;
  }

  /**
   * A WebSocket to the API: from the demo's page, with its cookie, one more
   * for this visitor. It is closed when the visitor's session ends (the page
   * renews it while it is open, and reconnects with the renewed cookie,
   * checked again at that upgrade). → its release, or the status to refuse
   * it with.
   * @param {import("node:http").IncomingMessage} req
   * @param {{ end: (data?: any) => void, destroy: () => void }} socket
   */
  function takeSocket(req, socket) {
    const key = who(req);
    const exp = sameOrigin(req) ? session.check(req, null, key) : 0;
    if (!exp) return 403;
    if (rateRoom(req)) return 429;
    const net = network(req);
    const ofNetwork = net ? networkSockets.take(net) : () => {};
    if (!ofNetwork) return 429;
    const ofVisitor = sockets.take(key);
    if (!ofVisitor) { ofNetwork(); return 429; }
    const release = () => { ofVisitor(); ofNetwork(); };
    const entry = { exp, timer: /** @type {any} */ (null) };
    const set = live.get(key) ?? new Set();
    live.set(key, set.add(entry));
    const due = () => {
      const left = entry.exp - now();
      if (left > 0) {
        entry.timer = setTimeout(due, Math.min(left, 60_000));
        entry.timer.unref?.();
        return;
      }
      // A close frame (1008, the session ended), then the connection.
      try { socket.end(Buffer.from([0x88, 0x02, 0x03, 0xf0])); } catch { /* gone */ }
      setTimeout(() => socket.destroy(), 2000).unref();
    };
    due();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      clearTimeout(entry.timer);
      set.delete(entry);
      if (!set.size) live.delete(key);
      release();
    };
  }

  /** Whether a `wallet` subscription is one of the tracker's wallets. */
  function trackedWallet(msg) {
    const w = String(msg.wallet ?? "");
    return trackedAddresses.has(/^0x[0-9a-fA-F]{40}$/.test(w) ? w.toLowerCase() : w);
  }

  /**
   * Whether a message the browser sends on the API WebSocket may go on: the
   * channels the UI uses (\`wallet\` for the tracker's wallets only), and at
   * most \`limits.subscriptions\` at a time on all of the visitor's sockets
   * together. A subscription over that waits (it is sent upstream once the
   * visitor's other subscriptions make room: a reloaded page's new socket
   * while the old one is still closing). Its \`attach\` takes the way to send
   * a waiting frame upstream, its \`release\` gives the socket's back.
   * @param {import("node:http").IncomingMessage} req
   */
  function messageFilter(req) {
    const key = who(req);
    const net = network(req);
    // Who waits together: the visitors of one network make room for each other.
    const group = net ?? key;
    const subs = new Set();
    /** @type {{ id: string, frame: Buffer }[]} */
    const queue = [];
    /** @type {((frame: Buffer) => void) | null} */
    let forward = null;
    const room = () => (subscribed.get(key) || 0) < limits.subscriptions
      && (!net || (subscribed.get(net) || 0) < limits.subscriptions * limits.network);
    const add = (/** @type {string} */ k, /** @type {number} */ d) => {
      const n = (subscribed.get(k) || 0) + d;
      if (n > 0) subscribed.set(k, n); else subscribed.delete(k);
    };
    const count = (/** @type {number} */ d) => {
      add(key, d);
      if (net) add(net, d);
      // Room again: the waiting ones go once the frame that made it has gone on.
      if (d < 0 && waiting.has(group)) setImmediate(() => { for (const f of [...(waiting.get(group) ?? [])]) f(); });
    };
    const drain = () => {
      while (queue.length && forward && room()) {
        const q = /** @type {{ id: string, frame: Buffer }} */ (queue.shift());
        if (!subs.has(q.id)) { subs.add(q.id); count(1); }
        forward(q.frame);
      }
      if (!queue.length) unwait();
    };
    const unwait = () => {
      const w = waiting.get(group);
      if (w && w.delete(drain) && !w.size) waiting.delete(group);
    };
    const filter = (/** @type {string} */ text, /** @type {Buffer | undefined} */ frame) => {
      let msg;
      try { msg = JSON.parse(text); } catch { return false; }
      if (!msg || typeof msg !== "object" || !WS_OPS.has(msg.op)) return false;
      if (msg.op === "subscribe") {
        if (!WS_CHANNELS.has(msg.channel)) {
          logRefused(`ws channel ${String(msg.channel).slice(0, 40)}`);
          return false;
        }
        if (msg.channel === "wallet" && !trackedWallet(msg)) {
          logRefused("ws wallet outside the tracker");
          return false;
        }
        // The UI always names its subscription; one without a string id gets
        // an id of the API's own, which this count could not tell apart.
        if (!validId(msg.id)) return false;
        const id = msg.id;
        if (!subs.has(id)) {
          if (queue.length || !room()) {
            if (frame && queue.length < limits.subscriptions && !queue.some((q) => q.id === id)) {
              queue.push({ id, frame });
              waiting.set(group, (waiting.get(group) ?? new Set()).add(drain));
            }
            return false;
          }
          subs.add(id);
          count(1);
        }
      } else if (msg.op === "unsubscribe") {
        if (!validId(msg.id)) return false;
        const id = msg.id;
        const at = queue.findIndex((q) => q.id === id);
        if (at >= 0) {
          queue.splice(at, 1);
          if (!queue.length) unwait();
          return false;
        }
        if (subs.delete(id)) count(-1);
      }
      return true;
    };
    filter.attach = (/** @type {(frame: Buffer) => void} */ send) => { forward = send; drain(); };
    filter.release = () => {
      forward = null;
      queue.length = 0;
      unwait();
      const n = subs.size;
      subs.clear();
      if (n) count(-n);
    };
    return filter;
  }

  return { api, page, refuseProxy, takeSocket, messageFilter, get sockets() { return sockets.total; }, get visitors() { return perVisitor.size; } };
}
