/**
 * What every request and WebSocket goes through before Next.js:
 *
 *   - Host: only the names this server is meant to answer (DNS rebinding).
 *   - Writes under `/api/` carry `x-trade-ui: 1` and, if sent, a same-site
 *     Origin (a page on another site cannot add that header without a CORS
 *     preflight, which nothing here answers).
 *   - `/api/*`: the routes of server/api.mjs, then a session for the rest,
 *     which reaches Next.js with the gate's secret header (the route handlers
 *     check it; any copy sent by a client is dropped first).
 *   - `/api/ws`, `/api/solana/ws`: a session, then the proxies.
 *   - `/launch-media/<id>.<ext>`: an image uploaded for a launch, served
 *     without a session to the launch router that downloads it.
 *   - A lock ends every stream and socket a session opened, finished or not.
 *   - Under a base path (TRADE_UI_BASE_PATH), only that path is served; the
 *     routes here see it without the prefix, Next.js with it.
 *   - Demo mode (server/demo.mjs): no session; the demo's own cookie (set
 *     by its pages), limits and allowlists instead.
 */
import { hostAllowed } from "./config.mjs";
import { sendError } from "./api.mjs";
import { proxyApiWs, proxySolanaWs, rejectUpgrade } from "./ws-proxy.mjs";

/** Set on requests that passed the gate; Next's route handlers require it. */
export const GATE_HEADER = "x-trade-ui-gate";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The Origin header, when present, must be this site. */
function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host || "").toLowerCase();
  } catch {
    return false;
  }
}

function refuseHost(res) {
  res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(
    "Trade UI does not answer for this host name.\n"
    + "Behind a reverse proxy or a domain, set TRADE_UI_PUBLIC_URL (e.g. https://trade.example.com)"
    + " or TRADE_UI_ALLOWED_HOSTS and restart.\n",
  );
}

/**
 * @param {{
 *   config: any,
 *   auth: import("./auth.mjs").Auth,
 *   api: (req: any, res: any, pathname: string) => Promise<boolean>,
 *   next: (req: any, res: any) => unknown,
 *   secret: string,
 *   media?: ReturnType<typeof import("./launchMedia.mjs").createLaunchMedia>,
 *   demo?: ReturnType<typeof import("./demo.mjs").createDemo> | null,
 * }} deps
 */
export function createGate({ config, auth, api, next, secret, media, demo = null }) {
  const base = config.basePath || "";
  /** The path without the base path, or null when it is outside it. */
  const inside = (pathname) => {
    if (!base) return pathname;
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;
    return pathname.slice(base.length) || "/";
  };
  /** Sockets and responses a session holds open, ended when the vault locks. */
  const live = new Set();
  const track = (...items) => {
    for (const s of items) {
      live.add(s);
      s.once("close", () => live.delete(s));
    }
  };
  const hsts = config.publicUrl.startsWith("https:");

  async function onRequest(req, res) {
    let pathname;
    try {
      pathname = inside(new URL(req.url || "/", "http://local").pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!hostAllowed(config, req.headers.host)) return refuseHost(res);
    if (pathname === null) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    if (hsts) res.setHeader("strict-transport-security", "max-age=31536000");
    delete req.headers[GATE_HEADER];

    // A launch's uploaded token image, for the launch router to download:
    // no session (Raze has none), only an unguessable id (server/launchMedia.mjs).
    if (media && media.serve(req, res, pathname)) return;

    if (pathname.startsWith("/api/")) {
      if (!SAFE_METHODS.has(req.method || "GET") && (req.headers["x-trade-ui"] !== "1" || !originOk(req))) {
        return sendError(res, 403, "forbidden", "Cross-site request refused");
      }
      // Streams and long requests of a session end with the lock; the lock's
      // own routes answer, then close normally.
      if (!pathname.startsWith("/api/auth/")) track(res);
      if (await api(req, res, pathname)) return;
      if (demo) {
        if (demo.refuseProxy(req, res, pathname)) return;
      } else if (!auth.sessionOf(req)) return sendError(res, 401, "locked", "Locked: enter your password");
      req.headers[GATE_HEADER] = secret;
    } else if (demo) {
      // A page of the demo: the session cookie its calls need.
      demo.page(req, res);
    }
    return next(req, res);
  }

  function onUpgrade(req, socket, head) {
    const pathname = inside(String(req.url || "").split("?")[0]);
    if (pathname === "/api/ws" || pathname === "/api/solana/ws") {
      if (!hostAllowed(config, req.headers.host) || !originOk(req)) return rejectUpgrade(socket, 403, "Forbidden");
      if (demo) {
        // The market data only, a few sockets per visitor, the UI's channels,
        // until the visitor's session ends.
        if (pathname !== "/api/ws") return rejectUpgrade(socket, 403, "Forbidden");
        const release = demo.takeSocket(req, socket);
        if (typeof release !== "function") return rejectUpgrade(socket, release, release === 403 ? "Forbidden" : "Too Many Requests");
        const filter = demo.messageFilter(req);
        socket.once("close", () => { release(); filter.release(); });
        track(socket);
        proxyApiWs(config, req, socket, head, track, () => true, filter);
        return;
      }
      const token = auth.sessionOf(req);
      if (!token) return rejectUpgrade(socket, 401, "Unauthorized");
      // Tracked from now, not from the upstream's answer: a lock during the
      // handshake ends it too, and the session is checked again at the 101.
      track(socket);
      const allowed = () => auth.sessionOf(req) === token;
      if (pathname === "/api/ws") proxyApiWs(config, req, socket, head, track, allowed);
      else proxySolanaWs(config, req, socket, head, track, allowed);
      return;
    }
    // In dev Next adds its own upgrade listener for hot reload (/_next/webpack-hmr).
    if (!config.dev) socket.destroy();
  }

  function closeSockets() {
    for (const s of live) {
      try { s.destroy(); } catch { /* ignore */ }
    }
    live.clear();
  }

  return { onRequest, onUpgrade, closeSockets };
}
