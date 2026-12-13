/**
 * The routes of the orders, alerts and tracked wallets, and one live stream
 * of all three for the browser.
 *
 *   GET  /api/orders                 session: the orders and the engine's state
 *   POST /api/orders                 session: place orders (server/orders/model.mjs)
 *   POST /api/orders/:id/cancel      session
 *   POST /api/orders/:id/rearm       session: { confirmUnknown? }
 *   POST /api/orders/:id/delete      session: an order that is over
 *   GET  /api/alerts                 session (server/alerts.mjs)
 *   POST /api/alerts                 session: { chain, token, symbol?, name?, image?, metric, op, value }
 *   POST /api/alerts/:id/rearm       session
 *   POST /api/alerts/:id/delete      session
 *   GET  /api/tracked                session: the wallets followed (server/tracked.mjs)
 *   POST /api/tracked                session: { address, chains, label? }
 *   PATCH /api/tracked/:id           session: { label?, chains? }
 *   POST /api/tracked/:id/delete     session
 *   GET  /api/automation/events      session: server-sent events — `orders`,
 *                                    `alerts`, `alert` (one that just fired), `status`
 */
const ORDER_ROUTE = /^\/api\/orders\/(o_[0-9a-f]{16})\/(cancel|rearm|delete)$/;
const ALERT_ROUTE = /^\/api\/alerts\/(a_[0-9a-f]{16})\/(rearm|delete)$/;
const TRACKED_ROUTE = /^\/api\/tracked\/(t_[0-9a-f]{16})(?:\/(delete))?$/;
const HEARTBEAT_MS = 25_000;

export class AutomationError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Whether server/automation.mjs answers `pathname`. */
export function isAutomationPath(pathname) {
  return pathname === "/api/orders" || pathname.startsWith("/api/orders/")
    || pathname === "/api/alerts" || pathname.startsWith("/api/alerts/")
    || pathname === "/api/tracked" || pathname.startsWith("/api/tracked/")
    || pathname === "/api/automation/events";
}

/**
 * @param {{
 *   vault: import("./vault.mjs").Vault,
 *   orders: ReturnType<typeof import("./orders/engine.mjs").createOrderEngine>,
 *   alerts: ReturnType<typeof import("./alerts.mjs").createAlerts>,
 *   tracked: ReturnType<typeof import("./tracked.mjs").createTracked>,
 *   feed: ReturnType<typeof import("./market-feed.mjs").createMarketFeed>,
 * }} deps
 */
export function createAutomationRoutes({ vault, orders, alerts, tracked, feed }) {
  const status = () => ({ ...orders.status(), unlocked: vault.unlocked });

  /** The live stream: every list once, then again on each change. */
  function events(res) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    const send = (event, data) => {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    // Locked meanwhile: nothing to send, and the gate closes this stream.
    const safe = (fn) => () => {
      try { fn(); } catch { /* locked */ }
    };
    const sendOrders = safe(() => send("orders", { orders: orders.list(), status: status() }));
    const sendAlerts = safe(() => send("alerts", { alerts: alerts.list() }));
    sendOrders();
    sendAlerts();
    const offs = [
      orders.on("orders", sendOrders),
      alerts.on("alerts", sendAlerts),
      alerts.on("alert", (a) => send("alert", a)),
      feed.on("state", () => send("status", status())),
    ];
    const beat = setInterval(() => { if (!res.destroyed) res.write(": keep-alive\n\n"); }, HEARTBEAT_MS);
    res.once("close", () => {
      clearInterval(beat);
      for (const off of offs) off();
    });
  }

  /**
   * @returns {Promise<boolean>} false when the path is not ours
   */
  return async function handle(req, res, pathname, { requireSession, readJson, sendJson, touch }) {
    const method = req.method || "GET";
    if (!isAutomationPath(pathname)) return false;
    requireSession(req);
    if (pathname === "/api/automation/events" && method === "GET") {
      events(res);
      return true;
    }
    const body = method === "POST" || method === "PATCH" ? await readJson(req) : {};
    if (method !== "GET") touch();
    const ok = (out) => {
      sendJson(res, 200, out);
      return true;
    };

    if (pathname === "/api/orders") {
      if (method === "GET") return ok({ orders: orders.list(), status: status() });
      if (method === "POST") return ok({ orders: await orders.create(body) });
    }
    let m = ORDER_ROUTE.exec(pathname);
    if (m && method === "POST") {
      const [, id, action] = m;
      if (action === "cancel") return ok({ order: await orders.cancel(id) });
      if (action === "rearm") return ok({ order: await orders.rearm(id, { confirmUnknown: body.confirmUnknown === true }) });
      await orders.remove(id);
      return ok({ ok: true });
    }

    if (pathname === "/api/alerts") {
      if (method === "GET") return ok({ alerts: alerts.list() });
      if (method === "POST") return ok({ alert: await alerts.create(body) });
    }
    m = ALERT_ROUTE.exec(pathname);
    if (m && method === "POST") {
      if (m[2] === "rearm") await alerts.rearm(m[1]);
      else await alerts.remove(m[1]);
      return ok({ ok: true });
    }

    if (pathname === "/api/tracked") {
      if (method === "GET") return ok({ tracked: tracked.list() });
      if (method === "POST") return ok({ tracked: await tracked.add(body) });
    }
    m = TRACKED_ROUTE.exec(pathname);
    if (m) {
      if (!m[2] && method === "PATCH") return ok({ tracked: await tracked.update(m[1], body) });
      if (m[2] === "delete" && method === "POST") {
        await tracked.remove(m[1]);
        return ok({ ok: true });
      }
    }
    throw new AutomationError("not_found", "Not found", 404);
  };
}
