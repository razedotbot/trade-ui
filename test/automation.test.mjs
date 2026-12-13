/**
 * The market feed (server/market-feed.mjs) and tracked wallets
 * (server/tracked.mjs). The feed's socket is a fake with the WHATWG
 * WebSocket's shape.
 */
import { describe, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createMarketFeed, tokenKey } from "../server/market-feed.mjs";
import { checkTracked } from "../server/tracked.mjs";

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
