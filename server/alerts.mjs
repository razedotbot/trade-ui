/**
 * Price and market-cap alerts: fired by this server from the same market feed
 * as the orders (server/market-feed.mjs), once, in one vault write from active
 * to fired; the browsers that are open show them (notification and sound).
 * Like the orders they live encrypted in the vault, and are watched only
 * while it is unlocked.
 */
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { FeedError, MAX_FEED_TOKENS, tokenKey } from "./market-feed.mjs";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;

export class AlertError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const bad = (m) => new AlertError("bad_request", m);
const newId = () => `a_${crypto.randomBytes(8).toString("hex")}`;

function cleanText(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return s || null;
}

/** An alert request → the alert to keep. Throws a 400. */
export function checkAlert(body, chains) {
  const chain = String(body?.chain ?? "");
  if (!chains.includes(chain)) throw bad("Unknown chain");
  let token = String(body.token ?? "").trim();
  if (chain === "sol" ? !MINT_RE.test(token) : !EVM_RE.test(token)) throw bad("Not a token address of this chain");
  if (chain !== "sol") token = token.toLowerCase();
  const metric = String(body.metric ?? "");
  if (metric !== "price" && metric !== "mcap") throw bad("Alert on price or market cap");
  const op = String(body.op ?? "");
  if (op !== "above" && op !== "below") throw bad("Above or below");
  const value = body.value;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1e15) throw bad("Enter the value");
  let image = cleanText(body.image, 500);
  if (image && !/^https:\/\//.test(image)) image = null;
  return { chain, token, metric, op, value, symbol: cleanText(body.symbol, 24), name: cleanText(body.name, 60), image };
}

/** Whether `tick` sets off `alert`. */
export function alertHit(alert, tick) {
  const v = alert.metric === "mcap" ? tick.marketCapUsd : tick.priceUsd;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return (alert.op === "above" ? v >= alert.value : v <= alert.value) ? v : null;
}

/**
 * @param {{
 *   vault: import("./vault.mjs").Vault,
 *   feed: ReturnType<typeof import("./market-feed.mjs").createMarketFeed>,
 *   chains: string[],
 *   now?: () => number,
 *   log?: (m: string) => void,
 * }} deps
 */
export function createAlerts({ vault, feed, chains, now = Date.now, log = (m) => console.log(`[trade-ui] alerts: ${m}`) }) {
  const events = new EventEmitter();
  let mirror = [];
  const firing = new Set();
  const watching = new Map();
  let running = false;
  let epoch = 0;

  function refresh() {
    mirror = vault.unlocked ? vault.records("alerts") : [];
    const want = new Map();
    if (running) for (const a of mirror) if (a.status === "active") want.set(tokenKey(a.chain, a.token), a);
    for (const [k, release] of watching) if (!want.has(k)) { release(); watching.delete(k); }
    for (const [k, a] of want) {
      if (watching.has(k)) continue;
      try {
        watching.set(k, feed.retain(a.chain, a.token));
      } catch (e) {
        log(`cannot watch ${k}: ${e instanceof Error ? e.message : e}`);
      }
    }
    events.emit("alerts");
  }

  async function update(fn) {
    const out = await vault.updateRecords("alerts", fn);
    refresh();
    return out;
  }

  function onTick(tick) {
    if (!running) return;
    for (const a of mirror) {
      if (a.status !== "active" || firing.has(a.id) || tokenKey(a.chain, a.token) !== tick.key) continue;
      const v = alertHit(a, tick);
      if (v == null) continue;
      firing.add(a.id);
      const ep = epoch;
      update((list) => {
        const x = list.find((y) => y.id === a.id);
        if (!x || x.status !== "active" || epoch !== ep) return null;
        x.status = "fired";
        x.firedAt = now();
        x.firedValue = v;
        return x;
      })
        .then((x) => { if (x) events.emit("alert", x); })
        .catch((e) => log(`${a.id}: ${e instanceof Error ? e.message : e}`))
        .finally(() => firing.delete(a.id));
    }
  }
  feed.on("tick", onTick);

  const need = () => {
    if (!running || !vault.unlocked) throw new AlertError("locked", "Locked: enter your password", 401);
  };

  const judgeLast = (chain, token) => {
    const t = feed.last(chain, token);
    if (t) onTick(t);
  };

  return {
    resume() {
      if (running || !vault.unlocked) return;
      running = true;
      refresh();
      for (const a of mirror) if (a.status === "active") judgeLast(a.chain, a.token);
    },
    lock() {
      epoch += 1;
      running = false;
      refresh();
    },
    list() {
      need();
      return [...mirror].sort((x, y) => y.createdAt - x.createdAt);
    },
    async create(body) {
      need();
      const a = checkAlert(body, chains);
      if (!watching.has(tokenKey(a.chain, a.token)) && feed.size >= MAX_FEED_TOKENS) {
        throw new FeedError("too_many_tokens", "Orders and alerts already watch as many tokens as the feed allows");
      }
      const alert = { id: newId(), ...a, status: "active", createdAt: now(), firedAt: null, firedValue: null };
      await update((list) => { list.push(alert); });
      judgeLast(a.chain, a.token);
      return alert;
    },
    async rearm(id) {
      need();
      const ok = await update((list) => {
        const x = list.find((y) => y.id === id);
        if (!x) return false;
        x.status = "active";
        x.firedAt = null;
        x.firedValue = null;
        return true;
      });
      if (!ok) throw new AlertError("not_found", "Alert not found", 404);
      const a = mirror.find((y) => y.id === id);
      if (a) judgeLast(a.chain, a.token);
    },
    async remove(id) {
      need();
      const ok = await update((list) => {
        const i = list.findIndex((y) => y.id === id);
        if (i < 0) return false;
        list.splice(i, 1);
        return true;
      });
      if (!ok) throw new AlertError("not_found", "Alert not found", 404);
    },
    on(event, fn) {
      events.on(event, fn);
      return () => events.off(event, fn);
    },
  };
}

