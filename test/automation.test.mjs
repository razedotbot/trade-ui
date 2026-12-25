/**
 * The market feed (server/market-feed.mjs), alerts and tracked wallets
 * (server/automation.mjs). The feed's socket is a fake with the WHATWG
 * WebSocket's shape; alerts run on a real vault in a temporary folder.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../server/vault.mjs";
import { createMarketFeed, tokenKey } from "../server/market-feed.mjs";
import { alertHit, checkAlert, createAlerts } from "../server/alerts.mjs";
import { checkTracked } from "../server/tracked.mjs";

const KDF = { N: 1 << 10, r: 8, p: 1 };
const TOKEN = "4XXhTmR83SzyGZ7rN8c34BC7HrPHUc9qh2ErY88VUzwM";
const CHAINS = ["sol", "eth", "base"];

class FakeSocket {
  static all = [];
  constructor(url, opts) {
    this.url = url;
    this.opts = opts;
    this.readyState = 0;
    this.sent = [];
    FakeSocket.all.push(this);
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  frame(f) { this.onmessage?.({ data: JSON.stringify(f) }); }
}

describe("the market feed", () => {
  beforeEach(() => { FakeSocket.all = []; });

  test("a socket that stays open but answers nothing is dropped and opened again", async () => {
    const feed = createMarketFeed({ apiBase: "https://api.example", apiKey: "k" }, { WebSocket: FakeSocket, log: () => {}, pingMs: 20 });
    const release = feed.retain("sol", TOKEN);
    const ws = FakeSocket.all[0];
    ws.open();
    ws.frame({ id: tokenKey("sol", TOKEN), channel: "token", type: "snapshot", data: { priceUsd: 0.5 } });
    assert.equal(feed.state, "live");
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(ws.readyState, 3, "the silent socket is closed");
    assert.equal(feed.state, "down");
    assert.equal(feed.last("sol", TOKEN), null, "no price from the silent socket is kept");
    release();
    feed.close();
  });

  test("a socket that answers the pings stays live", async () => {
    // Slow enough that a busy machine does not miss two pings.
    const feed = createMarketFeed({ apiBase: "https://api.example", apiKey: "k" }, { WebSocket: FakeSocket, log: () => {}, pingMs: 150 });
    const release = feed.retain("sol", TOKEN);
    const ws = FakeSocket.all[0];
    ws.send = function (text) {
      this.sent.push(JSON.parse(text));
      if (JSON.parse(text).op === "ping") queueMicrotask(() => this.frame({ type: "pong" }));
    };
    ws.open();
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(feed.state, "live");
    assert.equal(FakeSocket.all.length, 1);
    assert.ok(ws.sent.filter((o) => o.op === "ping").length >= 3);
    release();
  });

  test("one socket with the key in a header, a token subscription per held token, ticks out", () => {
    const feed = createMarketFeed({ apiBase: "https://api.example", apiKey: "k_1" }, { WebSocket: FakeSocket, log: () => {} });
    assert.equal(FakeSocket.all.length, 0, "nothing held, no socket");
    const release = feed.retain("sol", TOKEN);
    const release2 = feed.retain("base", "0xABCDEF0000000000000000000000000000000001");
    const ws = FakeSocket.all[0];
    assert.equal(FakeSocket.all.length, 1);
    assert.equal(ws.url, "wss://api.example/ws");
    assert.equal(ws.opts.headers["x-api-key"], "k_1");
    assert.ok(!ws.url.includes("k_1"), "the key never rides in the URL");
    ws.open();
    assert.equal(feed.state, "live");
    assert.deepEqual(ws.sent.map((o) => [o.op, o.channel, o.chain, o.token]), [
      ["subscribe", "token", "sol", TOKEN],
      ["subscribe", "token", "base", "0xabcdef0000000000000000000000000000000001"],
    ]);
    const ticks = [];
    feed.on("tick", (t) => ticks.push(t));
    ws.frame({ id: tokenKey("sol", TOKEN), channel: "token", type: "snapshot", data: { priceUsd: 0.5, marketCapUsd: 500 } });
    ws.frame({ id: tokenKey("sol", TOKEN), channel: "token", type: "tick", data: { priceUsd: 0.6, marketCapUsd: 600, time: 7 } });
    ws.frame({ id: tokenKey("sol", TOKEN), channel: "token", type: "tick", data: { priceUsd: "x" } });
    ws.frame({ id: "other", channel: "token", type: "tick", data: { priceUsd: 1 } });
    assert.deepEqual(ticks.map((t) => [t.chain, t.priceUsd, t.marketCapUsd, t.kind]), [["sol", 0.5, 500, "snapshot"], ["sol", 0.6, 600, "tick"]]);
    assert.equal(feed.last("sol", TOKEN).priceUsd, 0.6);
    release();
    assert.deepEqual(ws.sent.at(-1), { op: "unsubscribe", id: tokenKey("sol", TOKEN) });
    release();
    assert.equal(feed.size, 1, "a second release does nothing");
    release2();
    assert.equal(feed.state, "idle");
    assert.equal(ws.readyState, 3, "the last release closes the socket");
  });

  test("a dropped socket comes back and subscribes again", async () => {
    const feed = createMarketFeed({ apiBase: "http://127.0.0.1:8810", apiKey: "k" }, { WebSocket: FakeSocket, log: () => {} });
    feed.retain("sol", TOKEN);
    const ws = FakeSocket.all[0];
    assert.equal(ws.url, "ws://127.0.0.1:8810/ws");
    ws.open();
    ws.close();
    assert.equal(feed.state, "down");
    await new Promise((r) => setTimeout(r, 1100));
    const again = FakeSocket.all[1];
    assert.ok(again, "reconnected");
    again.open();
    assert.equal(again.sent[0].token, TOKEN);
    feed.close();
  });

  test("no key: down, and nothing opens", () => {
    const feed = createMarketFeed({ apiBase: "https://api.example", apiKey: "" }, { WebSocket: FakeSocket, log: () => {} });
    feed.retain("sol", TOKEN);
    assert.equal(FakeSocket.all.length, 0);
    assert.equal(feed.state, "down");
    feed.close();
  });
});

describe("alerts", () => {
  let dir;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "trade-ui-alerts-")); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  function fakeFeed() {
    const ev = new EventEmitter();
    const last = new Map();
    let size = 0;
    return {
      get size() { return size; },
      retain() { size += 1; return () => { size -= 1; }; },
      last: (c, t) => last.get(tokenKey(c, t)) ?? null,
      on(e, fn) { ev.on(e, fn); return () => ev.off(e, fn); },
      tick(chain, token, priceUsd, marketCapUsd = null) {
        const t = { chain, token, key: tokenKey(chain, token), priceUsd, marketCapUsd };
        last.set(t.key, t);
        ev.emit("tick", t);
      },
    };
  }

  test("fires once on a burst, is kept fired across a lock, and can be armed again", async () => {
    const vault = new Vault({ dir, kdf: KDF });
    await vault.create("correct horse battery");
    const feed = fakeFeed();
    const alerts = createAlerts({ vault, feed, chains: CHAINS, log: () => {} });
    alerts.resume();
    const fired = [];
    alerts.on("alert", (a) => fired.push(a));
    // The next alert event: a fire is one vault write, however long it takes.
    const nextAlert = () => new Promise((r) => { const off = alerts.on("alert", (x) => { off(); r(x); }); });
    const a = await alerts.create({ chain: "sol", token: TOKEN, symbol: "XMAS", metric: "mcap", op: "above", value: 40_000 });
    assert.equal(feed.size, 1);
    const first = nextAlert();
    feed.tick("sol", TOKEN, 0.1, 39_000);
    for (let i = 0; i < 30; i++) feed.tick("sol", TOKEN, 0.1, 41_000 + i);
    await first;
    assert.equal(fired.length, 1);
    assert.equal(fired[0].firedValue, 41_000);
    assert.equal(feed.size, 0, "a fired alert watches nothing");
    vault.lock();
    alerts.lock();
    assert.throws(() => alerts.list(), (e) => e.status === 401);
    await vault.unlock("correct horse battery");
    alerts.resume();
    assert.equal(alerts.list()[0].status, "fired");
    const second = nextAlert();
    await alerts.rearm(a.id);
    await second;
    assert.equal(fired.length, 2, "armed again on a market cap still above: fires on the last tick");
    await alerts.remove(a.id);
    assert.equal(alerts.list().length, 0);
  });

  test("what an alert may be", () => {
    assert.equal(checkAlert({ chain: "base", token: "0xABCDEF0000000000000000000000000000000001", metric: "price", op: "below", value: 1 }, CHAINS).token,
      "0xabcdef0000000000000000000000000000000001");
    assert.throws(() => checkAlert({ chain: "sol", token: TOKEN, metric: "price", op: "sideways", value: 1 }, CHAINS), /Above or below/);
    assert.throws(() => checkAlert({ chain: "sol", token: TOKEN, metric: "price", op: "above", value: -1 }, CHAINS), /value/);
    assert.equal(checkAlert({ chain: "sol", token: TOKEN, metric: "price", op: "above", value: 1, image: "javascript:alert(1)" }, CHAINS).image, null);
    assert.equal(alertHit({ metric: "price", op: "below", value: 1 }, { priceUsd: 0.5 }), 0.5);
    assert.equal(alertHit({ metric: "price", op: "below", value: 1 }, { priceUsd: 1.5 }), null);
  });
});

describe("tracked wallets", () => {
  test("an address names its family; chains and label are checked", () => {
    const sol = checkTracked({ address: TOKEN, chains: ["sol"], label: "  whale\u0007 " }, CHAINS);
    assert.deepEqual(sol, { family: "sol", address: TOKEN, chains: ["sol"], label: "whale" });
    const evm = checkTracked({ address: "0xABCDEF0000000000000000000000000000000001", chains: ["eth", "base", "eth"] }, CHAINS);
    assert.deepEqual(evm.chains, ["eth", "base"]);
    assert.equal(evm.address, "0xabcdef0000000000000000000000000000000001");
    assert.throws(() => checkTracked({ address: "nope", chains: ["sol"] }, CHAINS), /Not a wallet/);
    assert.throws(() => checkTracked({ address: TOKEN, chains: [] }, CHAINS), /chains/);
    assert.throws(() => checkTracked({ address: TOKEN, chains: ["moon"] }, CHAINS), /Unknown chain/);
    assert.deepEqual(checkTracked({ label: "x" }, CHAINS, { partial: true }), { label: "x" });
  });
});
