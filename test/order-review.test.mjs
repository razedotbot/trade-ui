/**
 * The review of the order engine in 0.4.0 (run #1364): one test per finding,
 * each failing on 0.4.0 and passing since its fix. Fakes as in
 * test/orders.test.mjs; the EVM tests sign with the real server/evm.mjs
 * against a fake RPC. Nothing touches a network.
 *
 * This file imports only what 0.4.0 already had, so that on 0.4.0 each test
 * fails on its own assertion (the data folder lock is imported inside its
 * test). Two tests, marked, are the other side of a fix and held on 0.4.0.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Vault } from "../server/vault.mjs";
import { QuoteBook } from "../server/quotes.mjs";
import { createMarketFeed, tokenKey } from "../server/market-feed.mjs";
import { createOrderEngine, provenNotSent } from "../server/orders/engine.mjs";
import { createEvm, checkedTransactions, PERMIT2 } from "../server/evm.mjs";
import { createSolana, SolanaError } from "../server/solana.mjs";
import { keccak_256 } from "@noble/hashes/sha3.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KDF = { N: 1 << 10, r: 8, p: 1 };
const PW = "correct horse battery";
const TOKEN = "4XXhTmR83SzyGZ7rN8c34BC7HrPHUc9qh2ErY88VUzwM";
const CHAINS = ["sol", "eth", "bsc", "base"];
const WSOL = "So11111111111111111111111111111111111111112";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
/** SOL and ETH in USD, as the feed prices them (their wrapped tokens). */
const SOL_USD = 200;
const ETH_USD = 2480;
const fixture = (n) => JSON.parse(fs.readFileSync(path.join(root, "test", "fixtures", n), "utf8"));

let dir;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "trade-ui-review-"));
});
afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(engine) {
  for (let i = 0; i < 3000; i++) {
    await sleep(2);
    if (engine.busy === 0) {
      await sleep(10);
      if (engine.busy === 0) return;
    }
  }
  throw new Error("the engine never went idle");
}
async function until(cond, what) {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await sleep(2);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function fakeFeed() {
  const ev = new EventEmitter();
  const last = new Map();
  const feed = {
    state: "live",
    size: 0,
    retain() { return () => {}; },
    last: (chain, token) => last.get(tokenKey(chain, token)) ?? null,
    on(e, fn) { ev.on(e, fn); return () => ev.off(e, fn); },
    tick(chain, token, priceUsd, marketCapUsd = null) {
      const t = { chain, token, key: tokenKey(chain, token), priceUsd, marketCapUsd, time: Date.now(), kind: "tick" };
      last.set(t.key, t);
      ev.emit("tick", t);
    },
  };
  // The chains' coins, which price the router's quotes.
  last.set(tokenKey("sol", WSOL), { chain: "sol", token: WSOL, key: tokenKey("sol", WSOL), priceUsd: SOL_USD, time: Date.now() });
  last.set(tokenKey("base", WETH_BASE), { chain: "base", token: WETH_BASE, key: tokenKey("base", WETH_BASE), priceUsd: ETH_USD, time: Date.now() });
  return feed;
}

/** A Solana router quoting at `price()` USD per token (6 decimals), SOL at SOL_USD. */
function fakeQuotes(price = () => 1) {
  const book = new QuoteBook();
  const q = {
    book, status: 200, asked: 0, worse: 1,
    async quote(sp) {
      q.asked += 1;
      const p = Object.fromEntries(sp);
      if (q.status !== 200) return { status: q.status, body: { error: "not_ready", reason: "router restarting" } };
      const a = Number(p.amount);
      const out = p.inputMint === WSOL
        ? (a / 1e9) * SOL_USD / price() / q.worse * 1e6
        : (a / 1e6) * price() / SOL_USD / q.worse * 1e9;
      const outAmount = String(Math.max(1, Math.floor(out)));
      const quote = { inputMint: p.inputMint, outputMint: p.outputMint, inAmount: p.amount, outAmount, otherAmountThreshold: outAmount, routePlan: [{}] };
      return { status: 200, body: { ...quote, quoteToken: book.put(quote) } };
    },
  };
  return q;
}

/** A Solana where sends land at once; `confirmed` holds what the chain shows. */
function fakeSolana({ balance = 1000n } = {}) {
  const s = {
    balance, sent: [], n: 0, gate: null, sendError: null,
    confirmed: new Set(), autoConfirm: true,
    async tokenBalance() { return s.balance; },
    async mintDecimals() { return 6; },
    async swap(wallet, { quote }, { stillUnlocked, beforeSend }) {
      const n = ++s.n;
      if (s.gate) await s.gate;
      if (!stillUnlocked()) throw Object.assign(new Error("Locked"), { code: "locked", status: 401 });
      const signature = `sig${n}`;
      await beforeSend({ signature, lastValidBlockHeight: 1000, sentSlot: s.sentSlot ?? null });
      // The transaction reaches the leader and lands...
      s.sent.push({ signature, quote });
      if (quote.inputMint === TOKEN) s.balance -= BigInt(quote.inAmount);
      if (s.autoConfirm) s.confirmed.add(signature);
      // ...whatever the RPC then answers.
      if (s.sendError) { const e = s.sendError; s.sendError = null; throw e; }
      return { signature };
    },
    async signatureState(sig) { return s.confirmed.has(sig) ? { state: "confirmed" } : { state: "pending" }; },
  };
  return s;
}

async function setup({ solana = fakeSolana(), evm = null, quotes, feed = fakeFeed(), vault, evmConfirmTimeoutMs = 2000, nonceWaitMs = 2000 } = {}) {
  const v = vault ?? new Vault({ dir, kdf: KDF });
  if (!vault) {
    await v.create(PW);
    await v.generate("sol");
    await v.generate("evm");
  }
  const [sol] = v.list().filter((w) => w.family === "sol");
  const [ev] = v.list().filter((w) => w.family === "evm");
  const price = () => feed.last("sol", TOKEN)?.priceUsd ?? 1;
  const q = quotes ?? fakeQuotes(price);
  const engine = createOrderEngine({
    vault: v, feed, solana, quotes: q, evm: evm ?? {}, chains: CHAINS, maxSlippageBps: 5000,
    confirmPollMs: 1, rearmDelayMs: 0, log: () => {}, evmConfirmTimeoutMs, nonceWaitMs,
  });
  await engine.resume();
  /** The server stops and starts again on the same vault. */
  const restart = async (opts = {}) => {
    engine.lock();
    const again = createOrderEngine({
      vault: v, feed, solana, quotes: q, evm: evm ?? {}, chains: CHAINS, maxSlippageBps: 5000,
      confirmPollMs: 1, rearmDelayMs: 0, log: () => {}, evmConfirmTimeoutMs, nonceWaitMs, ...opts,
    });
    await again.resume();
    return again;
  };
  return { vault: v, feed, quotes: q, solana, engine, sol, ev, restart };
}

const byKind = (engine) => Object.fromEntries(engine.list().map((o) => [`${o.kind}:${o.share ?? ""}:${o.trigger.value}`, o]));

// ── a tiny RLP reader: the nonce and fees of a signed EIP-1559 transaction ──

function rlpItem(b, i) {
  const p = b[i];
  if (p < 0x80) return [b.subarray(i, i + 1), i + 1];
  if (p < 0xb8) return [b.subarray(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80];
  if (p < 0xc0) {
    const ll = p - 0xb7;
    const len = Number(BigInt(`0x${Buffer.from(b.subarray(i + 1, i + 1 + ll)).toString("hex")}`));
    return [b.subarray(i + 1 + ll, i + 1 + ll + len), i + 1 + ll + len];
  }
  let start; let len;
  if (p < 0xf8) { start = i + 1; len = p - 0xc0; } else {
    const ll = p - 0xf7;
    len = Number(BigInt(`0x${Buffer.from(b.subarray(i + 1, i + 1 + ll)).toString("hex")}`));
    start = i + 1 + ll;
  }
  const items = [];
  let j = start;
  while (j < start + len) { const [it, n] = rlpItem(b, j); items.push(it); j = n; }
  return [items, start + len];
}
const big = (bytes) => (bytes.length ? BigInt(`0x${Buffer.from(bytes).toString("hex")}`) : 0n);
function decodeTx(raw) {
  const b = Buffer.from(raw.slice(2), "hex");
  assert.equal(b[0], 2, "an EIP-1559 transaction");
  const [f] = rlpItem(b, 1);
  const hex = (bytes) => `0x${Buffer.from(bytes).toString("hex")}`;
  return { nonce: big(f[1]), tip: big(f[2]), maxFee: big(f[3]), to: hex(f[5]), data: hex(f[7]), hash: `0x${Buffer.from(keccak_256(b)).toString("hex")}` };
}

/**
 * The real EVM signer against a fake Base RPC with a mempool. `answer(raw)`
 * decides what eth_sendRawTransaction says ("ok", an error body, or
 * "drop": the RPC errors and the pool never got it); `mine` mines what is
 * in the pool when receipts are asked for.
 */
/**
 * A fake node's batches: one node answers the calls in order, as a real
 * batch does. eth_blockNumber: each read is a new block (the chain moves on
 * while the engine looks).
 */
function withBatches(single, node) {
  node.block = node.block ?? 100;
  const one = async (url, call) => {
    if (call.method === "eth_blockNumber") {
      node.block += 1;
      return { jsonrpc: "2.0", id: call.id, result: `0x${node.block.toString(16)}` };
    }
    const r = await single(url, { body: JSON.stringify(call) });
    return { ...(await r.json()), id: call.id };
  };
  return async (url, init) => {
    if (!url.startsWith("http://rpc/") || !init?.body) return single(url, init);
    const body = JSON.parse(init.body);
    if (Array.isArray(body)) {
      if (node.noBatches) return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch requests are not supported" } }));
      const out = [];
      for (const c of body) out.push(await one(url, c));
      return new Response(JSON.stringify(out));
    }
    if (body.method === "eth_blockNumber") return new Response(JSON.stringify(await one(url, body)));
    return single(url, init);
  };
}

function evmBench({ answer = () => "ok", mine = true } = {}) {
  const QUOTE = fixture("evm-quote-buy.json");
  const BUILD = fixture("evm-swap-buy.json");
  const pool = new Map(); // hash → { raw, nonce }
  const mined = new Map(); // hash → { nonce }
  const sends = [];
  const b = { QUOTE, pool, mined, sends, walletAddr: null, mine, minedCount: 0n };
  const pendingCount = () => {
    let n = b.minedCount;
    const nonces = [...pool.values()].map((t) => t.nonce).sort((x, y) => (x < y ? -1 : 1));
    for (const x of nonces) if (x === n) n += 1n;
    return n;
  };
  const fetch = withBatches(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    const err = (message) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message } }));
    if (url.startsWith("http://rpc/")) {
      const [p0] = body.params ?? [];
      switch (body.method) {
        case "eth_getTransactionCount":
          return ok(`0x${(body.params[1] === "pending" ? pendingCount() : b.minedCount).toString(16)}`);
        case "eth_sendRawTransaction": {
          const t = decodeTx(p0);
          sends.push(t);
          const a = answer(t, sends.length);
          if (a === "drop") return err("request timed out");
          // Same nonce, higher fee: a replacement.
          for (const [h, x] of pool) if (x.nonce === t.nonce) pool.delete(h);
          pool.set(t.hash, { raw: p0, nonce: t.nonce });
          if (a === "ok") return ok(t.hash);
          return err(a);
        }
        case "eth_getTransactionReceipt": {
          if (b.mine) {
            for (const [h, x] of [...pool].sort((m, n) => (m[1].nonce < n[1].nonce ? -1 : 1))) {
              if (x.nonce === b.minedCount) { pool.delete(h); mined.set(h, x); b.minedCount += 1n; }
            }
          }
          return ok(mined.has(p0) ? { status: "0x1", blockNumber: "0x10" } : null);
        }
        case "eth_getTransactionByHash": return ok(pool.has(p0) || mined.has(p0) ? { hash: p0 } : null);
        case "eth_call": return ok(body.params[0].data === "0x313ce567" ? `0x${(6).toString(16).padStart(64, "0")}` : `0x${"0".repeat(64)}`);
        case "eth_getBlockByNumber": return ok({ baseFeePerGas: "0x3b9aca00" });
        case "eth_maxPriorityFeePerGas": return ok("0x3b9aca00");
        default: return ok("0x0");
      }
    }
    const p = url.replace("http://router/evm", "").split("?")[0];
    if (p === "/quote") return new Response(JSON.stringify(QUOTE));
    if (p === "/swap") {
      const x = structuredClone(BUILD);
      for (const tx of [...x.setupTransactions, x.swapTransaction]) tx.from = b.walletAddr;
      delete x.costs;
      return new Response(JSON.stringify(x));
    }
    return new Response("{}", { status: 404 });
  }, b);
  b.evm = createEvm({ routerEvmBase: "http://router/evm", apiKey: "test", maxSlippageBps: 5000,
    evmRpc: { base: { http: "http://rpc/base", ws: "" } } }, { fetch, WebSocket: null, pollMs: 2 });
  return b;
}

async function evmLimitBuy(s, b) {
  b.walletAddr = s.ev.address;
  const USDC = b.QUOTE.outputMint.toLowerCase();
  // 0.001 ETH → 2.48 USDC with ETH at $2480: $1.00 a USDC, inside a $1 limit + 5 %.
  await s.engine.create({ chain: "base", token: USDC, walletIds: [s.ev.id], slippageBps: 500,
    legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: b.QUOTE.inAmount }] });
  return USDC;
}

// ── F1 ───────────────────────────────────────────────────────────────────

describe("F1: an error body after the send is no proof it did not go out", () => {
  test("Solana: the transaction lands, the RPC answers 'Internal error': settled on chain, bought once", async () => {
    const s = await setup();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "100000000" }] });
    // A load-balanced RPC that forwarded the transaction, then answered
    // {"error":{"code":-32603,"message":"Internal error"}}.
    s.solana.sendError = Object.assign(new SolanaError("rpc", "Internal error", 422), { rpcCode: -32603, preflightRefused: false });
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "one buy for one order");
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("EVM: a gateway times out after the pool took the swap: settled by its receipt, sent once", async () => {
    const b = evmBench({ answer: (t, n) => (n === 1 ? "request timed out" : "ok") });
    const s = await setup({ evm: b.evm });
    const USDC = await evmLimitBuy(s, b);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(b.sends.length, 1, "one swap for one order");
    assert.equal(s.engine.list()[0].status, "filled");
  });
});

// ── F2 ───────────────────────────────────────────────────────────────────

describe("F2: take-profit levels and the balance in between", () => {
  test("TP 50% + TP 50% + SL 100%: the second level waits for the first, sells the rest, then the stop is cancelled", async () => {
    const s = await setup();
    s.solana.autoConfirm = false;
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500, legs: [
      { kind: "take_profit", metric: "price", value: 2, share: 50 },
      { kind: "take_profit", metric: "price", value: 3, share: 50 },
      { kind: "stop_loss", metric: "price", value: 0.5, share: 100 },
    ] });
    s.feed.tick("sol", TOKEN, 2.1); // TP1 fires, sells 500, lands; not confirmed yet
    await until(() => s.solana.sent.length >= 1, "TP1's send");
    s.feed.tick("sol", TOKEN, 3.2); // the price runs through TP2 meanwhile
    await sleep(30);
    s.solana.confirmed.add("sig1");
    await until(() => s.solana.sent.length >= 2 || s.engine.busy === 0, "TP2");
    s.solana.confirmed.add("sig2");
    await idle(s.engine);
    const o = byKind(s.engine);
    assert.equal(s.solana.sent[0].quote.inAmount, "500");
    assert.equal(s.solana.sent[1]?.quote.inAmount, "500", "TP2 sold the rest");
    assert.equal(s.solana.balance, 0n);
    assert.equal(o["take_profit:50:3"].status, "filled");
    assert.equal(o["stop_loss:100:0.5"].status, "cancelled", "cancelled because nothing is left");
  });

  test("the group closes on the wallet's balance, not on the shares: a stop is kept while tokens remain", async () => {
    const s = await setup();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500, legs: [
      { kind: "take_profit", metric: "price", value: 2, share: 100 },
      { kind: "stop_loss", metric: "price", value: 0.5, share: 100 },
    ] });
    // The take-profit sells everything it reads, but 300 more arrive at once (a buy by hand).
    const swap = s.solana.swap.bind(s.solana);
    s.solana.swap = async (...a) => { const r = await swap(...a); s.solana.balance += 300n; return r; };
    s.feed.tick("sol", TOKEN, 2.1);
    await idle(s.engine);
    assert.equal(byKind(s.engine)["stop_loss:100:0.5"].status, "active", "300 still held: the stop stays");
  });
});

// ── F5 ───────────────────────────────────────────────────────────────────

describe("F5: no order judged on a price from before the socket dropped", () => {
  test("socket down, last price 0.85 (old): a stop-loss at 0.9 placed now does not sell", async () => {
    const sockets = [];
    class FakeWS {
      constructor() { this.readyState = 0; this.sent = []; sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 1); }
      send(m) { this.sent.push(JSON.parse(m)); }
      close() { this.readyState = 3; }
    }
    const feed = createMarketFeed({ apiBase: "http://api.test", apiKey: "k" }, { WebSocket: FakeWS, log: () => {} });
    const s = await setup({ feed });
    const release = feed.retain("sol", TOKEN); // an alert on this token, say
    await sleep(10);
    const ws = sockets[0];
    const frame = (token, priceUsd) => ws.onmessage({ data: JSON.stringify({ channel: "token", type: "snapshot", id: tokenKey("sol", token), data: { priceUsd, time: Date.now() - 600_000 } }) });
    frame(TOKEN, 0.85);
    ws.onclose(); // the socket drops; the feed reconnects later
    assert.equal(feed.state, "down");
    assert.equal(feed.last("sol", TOKEN), null, "no price while down");
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.9, share: 100 }] });
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 0, "nothing sold on an old price");
    assert.equal(s.engine.list()[0].status, "active");
    release();
    feed.close();
  });
  test("the control: once the socket is back, a fresh snapshot at 0.85 sells", async () => {
    const sockets = [];
    class FakeWS {
      constructor() { this.readyState = 0; this.sent = []; sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 1); }
      send(m) { this.sent.push(JSON.parse(m)); }
      close() { this.readyState = 3; }
    }
    const feed = createMarketFeed({ apiBase: "http://api.test", apiKey: "k" }, { WebSocket: FakeWS, log: () => {} });
    const s = await setup({ feed });
    const release = feed.retain("sol", TOKEN);
    await sleep(10);
    const snapshot = (ws, token, priceUsd, time = Date.now()) => ws.onmessage({ data: JSON.stringify({ channel: "token", type: "snapshot", id: tokenKey("sol", token), data: { priceUsd, time } }) });
    snapshot(sockets[0], TOKEN, 0.85, Date.now() - 600_000);
    sockets[0].onclose();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.9, share: 100 }] });
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 0, "nothing on the old price");
    await until(() => sockets.length >= 2 && sockets[1].readyState === 1, "the reconnect");
    await sleep(20);
    snapshot(sockets[1], WSOL, SOL_USD);
    snapshot(sockets[1], TOKEN, 0.85);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "sold on the fresh price");
    release();
    feed.close();
  });
});

// ── F6 ───────────────────────────────────────────────────────────────────

describe("F6: the router's price must be on the right side of the trigger", () => {
  test("a limit buy at $1 fires on a $0.99 tick, the route costs $10: nothing signed; a fair route fills", async () => {
    const s = await setup();
    s.quotes.worse = 10;
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "100000000" }] });
    s.feed.tick("sol", TOKEN, 0.99);
    await idle(s.engine);
    assert.equal(s.solana.n, 0, "not built, not signed");
    const o = s.engine.list()[0];
    assert.equal(o.status, "active");
    assert.match(o.error, /router's price .* past the order's/);
    s.quotes.worse = 1;
    s.feed.tick("sol", TOKEN, 0.99);
    await idle(s.engine);
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("a stop-loss fired by an outlier print sells nothing while the router's price is above the stop", async () => {
    const s = await setup();
    let fair = 1.0;
    s.quotes.quote = ((orig) => async (sp) => {
      // The pool the router trades on is still at $1, whatever the tick said.
      const tickPrice = s.feed.last("sol", TOKEN).priceUsd;
      s.quotes.worse = tickPrice / fair;
      return orig(sp);
    })(s.quotes.quote.bind(s.quotes));
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.5, share: 100 }] });
    s.feed.tick("sol", TOKEN, 0.2); // one print on a thin pool
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 0);
    fair = 0.2;
    s.feed.tick("sol", TOKEN, 0.2);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "sold once the route is there too");
  });
});

// ── F3 ───────────────────────────────────────────────────────────────────

describe("F3: a router outage does not kill a stop-loss", () => {
  test("three ticks during a 503: still armed; the router back, it sells", async () => {
    const s = await setup();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.5, share: 100 }] });
    s.quotes.status = 503;
    for (let i = 0; i < 3; i++) { s.feed.tick("sol", TOKEN, 0.4); await idle(s.engine); }
    const o = s.engine.list()[0];
    assert.equal(o.status, "active");
    assert.equal(o.attempts, 0, "nothing signed: no attempt used");
    s.quotes.status = 200;
    s.feed.tick("sol", TOKEN, 0.4);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1);
    assert.equal(s.engine.list()[0].status, "filled");
  });
});

// ── F4 ───────────────────────────────────────────────────────────────────

describe("F4: lock and unlock while an order builds", () => {
  test("the order is armed again, and sells on the next price", async () => {
    const s = await setup();
    let release;
    s.solana.gate = new Promise((r) => { release = r; });
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.5, share: 100 }] });
    s.feed.tick("sol", TOKEN, 0.4);
    await until(() => s.solana.n >= 1, "the router's build");
    s.engine.lock(); s.vault.lock(); // what auth.lock does
    await s.vault.unlock(PW);
    await s.engine.resume();
    s.solana.gate = null;
    release();
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.3);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "the stop-loss sells");
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("a lock after the unlock check: the save refuses, and the order is armed again, not failed", async () => {
    const s = await setup();
    let release;
    s.solana.gate = new Promise((r) => { release = r; });
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.5, share: 100 }] });
    // The run passes the unlock check, then a lock and unlock come before its save.
    const swap = s.solana.swap.bind(s.solana);
    s.solana.swap = async (w, q, o) => swap(w, q, { ...o, stillUnlocked: () => true });
    s.feed.tick("sol", TOKEN, 0.4);
    await until(() => s.solana.n >= 1, "the router's build");
    s.engine.lock(); s.vault.lock();
    await s.vault.unlock(PW);
    await s.engine.resume();
    s.solana.gate = null;
    s.solana.swap = swap;
    release();
    await idle(s.engine);
    assert.notEqual(s.engine.list()[0].status, "failed");
    s.feed.tick("sol", TOKEN, 0.3);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1);
  });
});

// ── F7 ───────────────────────────────────────────────────────────────────

describe("F7: two servers on one data folder", () => {
  test("the compare-and-set holds on the file: one order, one sell", async () => {
    const s = await setup();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 0.5, share: 100 }] });
    // A second Trade UI (another PORT, the same TRADE_UI_DATA_DIR), unlocked too.
    const v2 = new Vault({ dir, kdf: KDF });
    await v2.unlock(PW);
    const sol2 = fakeSolana();
    const feed2 = fakeFeed();
    const e2 = createOrderEngine({ vault: v2, feed: feed2, solana: sol2, quotes: fakeQuotes(() => 0.4), evm: {}, chains: CHAINS,
      maxSlippageBps: 5000, confirmPollMs: 1, rearmDelayMs: 0, log: () => {} });
    await e2.resume();
    s.feed.tick("sol", TOKEN, 0.4);
    feed2.tick("sol", TOKEN, 0.4);
    await idle(s.engine);
    await idle(e2);
    assert.equal(s.solana.sent.length + sol2.sent.length, 1, "one order, one sell");
    e2.lock();
  });

  test("a second server on the folder refuses to start; it can once the first is gone", async () => {
    const { lockDataDir } = await import("../server/datadir-lock.mjs");
    const holder = spawn(process.execPath, ["-e", `
      import(${JSON.stringify(new URL("../server/datadir-lock.mjs", import.meta.url).href)})
        .then((m) => { m.lockDataDir(${JSON.stringify(dir)}); console.log("held"); setInterval(() => {}, 1000); });
    `], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => holder.stdout.once("data", r));
    assert.throws(() => lockDataDir(dir), /Another Trade UI/);
    holder.kill("SIGKILL");
    await new Promise((r) => holder.once("exit", r));
    const release = lockDataDir(dir);
    release();
  });
});

// ── F8 ───────────────────────────────────────────────────────────────────

describe("F8: a write survives a power loss", () => {
  test("after the rename, the folder is fsynced", async () => {
    const v = new Vault({ dir, kdf: KDF });
    await v.create(PW);
    const events = [];
    const open = fsp.open;
    const rename = fsp.rename;
    fsp.open = async (p, ...rest) => {
      const fh = await open(p, ...rest);
      if (path.resolve(String(p)) === path.resolve(dir)) {
        const sync = fh.sync.bind(fh);
        fh.sync = async () => { events.push("sync dir"); return sync(); };
      }
      return fh;
    };
    fsp.rename = async (...a) => { events.push("rename"); return rename(...a); };
    try {
      await v.updateRecords("orders", (list) => { list.push({ id: "o_1" }); });
    } finally {
      fsp.open = open;
      fsp.rename = rename;
    }
    assert.deepEqual(events.slice(-2), ["rename", "sync dir"]);
  });
});

// ── F9 ───────────────────────────────────────────────────────────────────

describe("F9: EVM nonces", () => {
  test("a transaction dropped from the pool leaves no gap: the next swap takes its nonce", async () => {
    const b = evmBench({ mine: false });
    const s = await setup({ evm: b.evm });
    b.walletAddr = s.ev.address;
    const wallet = s.vault.get(s.ev.id);
    const quote = async () => {
      const r = await b.evm.quote(new URLSearchParams({ chain: "base", inputMint: b.QUOTE.inputMint, outputMint: b.QUOTE.outputMint, amount: b.QUOTE.inAmount, slippageBps: "500" }));
      return b.evm.book.get(r.body.quoteToken);
    };
    await b.evm.swap(wallet, await quote());
    assert.equal(b.sends[0].nonce, 0n);
    b.pool.clear(); // a fee spike: the pool drops it
    await b.evm.swap(wallet, await quote());
    assert.equal(b.sends[1].nonce, 0n, "nonce 0 again, not 1 (which would wait on a gap forever)");
  });

  test("EVM: the gateway errs and the pool never got it: the retry reuses the nonce, so only one can land (held on 0.4.0 too, where a send error was taken as not sent)", async () => {
    const b = evmBench({ answer: (t, n) => (n === 1 ? "drop" : "ok") });
    const s = await setup({ evm: b.evm, evmConfirmTimeoutMs: 40 });
    const USDC = await evmLimitBuy(s, b);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(b.sends.length, 2);
    assert.equal(b.sends[0].nonce, b.sends[1].nonce, "the retry signs the same nonce");
    assert.equal(b.mined.size, 1, "one swap mined");
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("arming again an order whose swap is stuck in the pool replaces it: same nonce, higher fee", async () => {
    // Blocks are full until the replacement is sent.
    const b = evmBench({ mine: false, answer: (t, n) => { if (n === 2) b.mine = true; return "ok"; } });
    const s = await setup({ evm: b.evm, evmConfirmTimeoutMs: 40 });
    const USDC = await evmLimitBuy(s, b);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    const o = s.engine.list()[0];
    assert.equal(o.status, "unknown", "no receipt, still in the pool");
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    assert.equal(b.sends.length, 2);
    assert.equal(b.sends[1].nonce, b.sends[0].nonce, "the same nonce");
    assert.ok(b.sends[1].maxFee > b.sends[0].maxFee && b.sends[1].tip > b.sends[0].tip, "a higher fee");
    assert.equal(b.mined.size, 1, "only one of them is mined");
    assert.equal(s.engine.list()[0].status, "filled");
  });
});

// ── F10 ──────────────────────────────────────────────────────────────────

describe("F10: Solana expiry on a load-balanced RPC", () => {
  function lbSolana({ height, statusSlot, headSlot }) {
    const fetch = async (_url, init) => {
      const { method } = JSON.parse(init.body);
      let result;
      if (method === "getBlockHeight") result = height;
      else if (method === "getEpochInfo") result = { blockHeight: height, absoluteSlot: headSlot };
      else if (method === "getSlot") result = headSlot;
      // The node answering statuses has not seen the transaction's slot yet.
      else result = { context: { slot: statusSlot }, value: [null] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    };
    return createSolana({ rpcUrl: "http://rpc", routerBase: "http://router", apiKey: "", priorityMaxLamports: 7 }, { fetch });
  }

  test("just past the last valid height: not expired yet", async () => {
    const sol = lbSolana({ height: 1001, statusSlot: 9000, headSlot: 9000 });
    assert.equal((await sol.signatureState("s", 1000)).state, "pending");
  });

  test("well past it, but the status comes from a node behind the height's: not expired", async () => {
    const sol = lbSolana({ height: 1500, statusSlot: 8000, headSlot: 9000 });
    assert.equal((await sol.signatureState("s", 1000)).state, "pending");
  });

  test("well past it, on a node that has caught up: expired (the control; held on 0.4.0 too)", async () => {
    const sol = lbSolana({ height: 1500, statusSlot: 9000, headSlot: 9000 });
    assert.equal((await sol.signatureState("s", 1000, 8900)).state, "expired");
  });
});

// ── v0.4.1 re-check: N1, N2, N3, P ─────────────────────────────────────────

/**
 * The real EVM signer against a fake Base node that enforces nonces: "nonce
 * too low" under the mined count, "replacement transaction underpriced" for
 * a same-nonce transaction without a 10 % higher tip. `answer(t, n)`: "ok",
 * an error message (the pool took it, the RPC still answered an error),
 * "mine:<message>" (mined at once, then the error: a gateway that retried
 * the POST), "foreign:<message>" (another transaction of the wallet took the
 * nonce first) or "drop" (the RPC errs and the pool never got it).
 * `mineIf(t)` decides what is mined when receipts are read.
 */
function evmNode({ sell = false, answer = () => "ok", mineIf = () => true } = {}) {
  const QUOTE = fixture(sell ? "evm-quote-sell.json" : "evm-quote-buy.json");
  const BUILD = fixture(sell ? "evm-swap-sell.json" : "evm-swap-buy.json");
  const n = { QUOTE, pool: new Map(), mined: new Map(), sends: [], answers: [], minedCount: 0n, allowance: false, walletAddr: null, tokenBalance: 5000000n, mineIf, lag: 0, onLatest: null };
  const pendingCount = () => {
    let c = n.minedCount;
    for (const x of [...n.pool.values()].map((t) => t.nonce).sort((a, b) => (a < b ? -1 : 1))) if (x === c) c += 1n;
    return c;
  };
  const mineOne = (h, t) => {
    n.pool.delete(h);
    n.mined.set(h, { ...t, minedAt: n.block });
    n.minedCount += 1n;
    if (t.data.startsWith("0x095ea7b3")) n.allowance = true;
  };
  /** Mine `h` now (any other transaction on its nonce leaves the pool). */
  n.mineHash = (h) => {
    const t = n.pool.get(h);
    for (const [k, x] of n.pool) if (x.nonce === t.nonce) n.pool.delete(k);
    mineOne(h, t);
  };
  /** What a node `lag` blocks behind shows of a mined transaction: nothing yet. */
  const shown = (h) => n.mined.has(h) && n.block >= n.mined.get(h).minedAt + n.lag;
  const mine = () => {
    for (;;) {
      const e = [...n.pool].find(([, t]) => t.nonce === n.minedCount);
      if (!e || !n.mineIf(e[1])) return;
      mineOne(e[0], e[1]);
    }
  };
  const fetch = withBatches(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    const err = (message) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message } }));
    if (url.startsWith("http://rpc/")) {
      const [p0] = body.params ?? [];
      switch (body.method) {
        case "eth_getTransactionCount": {
          const at = body.params[1];
          if (at.startsWith("0x")) {
            // At a past block: what was mined by then (`n.pruned`: a node without that state).
            const b = Number(BigInt(at));
            if (n.pruned != null && b < n.block - n.pruned) return err("missing trie node");
            return ok(`0x${[...n.mined.values()].filter((x) => x.minedAt <= b).length.toString(16)}`);
          }
          if (at !== "pending" && n.onLatest) { const f = n.onLatest; n.onLatest = null; f(); }
          return ok(`0x${(at === "pending" ? pendingCount() : n.minedCount).toString(16)}`);
        }
        case "eth_sendRawTransaction": {
          const t = decodeTx(p0);
          n.sends.push(t);
          if (t.nonce < n.minedCount) { n.answers.push("nonce too low"); return err("nonce too low"); }
          const a = answer(t, n.sends.length);
          if (a === "drop") { n.answers.push(a); return err("request timed out"); }
          if (a.startsWith("foreign:")) {
            n.mined.set(`0x${"f".repeat(56)}${String(n.mined.size).padStart(8, "0")}`, { nonce: t.nonce, data: "0x", minedAt: n.block });
            n.minedCount += 1n;
            n.answers.push(a);
            return err(a.slice(8));
          }
          const same = [...n.pool].find(([, x]) => x.nonce === t.nonce);
          if (same && t.tip * 10n < same[1].tip * 11n) { n.answers.push("underpriced"); return err("replacement transaction underpriced"); }
          if (same) n.pool.delete(same[0]);
          n.pool.set(t.hash, t);
          n.answers.push(a);
          if (a === "ok") return ok(t.hash);
          if (a.startsWith("mine:")) { mineOne(t.hash, t); return err(a.slice(5)); }
          if (a === "mined") { mineOne(t.hash, t); return ok(t.hash); }
          return err(a);
        }
        case "eth_getTransactionReceipt": mine(); return ok(shown(p0) ? { status: "0x1", blockNumber: `0x${n.mined.get(p0).minedAt.toString(16)}` } : null);
        case "eth_getTransactionByHash": return ok(n.pool.has(p0) || shown(p0) ? { hash: p0 } : null);
        case "eth_call": {
          const d = body.params[0].data;
          if (d === "0x313ce567") return ok(`0x${(6).toString(16).padStart(64, "0")}`);
          if (d.startsWith("0x70a08231")) return ok(`0x${n.tokenBalance.toString(16).padStart(64, "0")}`);
          return ok(`0x${"0".repeat(64)}`);
        }
        case "eth_getBlockByNumber": {
          if (p0 === "latest" || p0 === "pending") return ok({ baseFeePerGas: "0x3b9aca00" });
          // A past block, its transactions in full (`n.noBlocks`: a node that cannot serve it).
          const b = Number(BigInt(p0));
          if (n.noBlocks) return err("block not available");
          const transactions = [...n.mined].filter(([, x]) => x.minedAt === b)
            .map(([hash, x]) => ({ hash, from: n.walletAddr, nonce: `0x${x.nonce.toString(16)}` }));
          return ok({ number: p0, baseFeePerGas: "0x3b9aca00", transactions });
        }
        case "eth_maxPriorityFeePerGas": return ok("0x3b9aca00");
        default: return ok("0x0");
      }
    }
    const p = url.replace("http://router/evm", "").split("?")[0];
    if (p === "/quote") return new Response(JSON.stringify(QUOTE));
    if (p === "/swap") {
      const x = structuredClone(BUILD);
      // A real router leaves the approval out once the allowance is there.
      // `needApprove`: it asks for one again (a Permit2 allowance expired, a larger balance).
      if (sell && n.allowance && !n.needApprove) { x.setupTransactions = []; x.simulation.gasUsed = x.simulation.gasUsed.slice(-1); }
      for (const tx of [...x.setupTransactions, x.swapTransaction]) tx.from = n.walletAddr;
      delete x.costs;
      return new Response(JSON.stringify(x));
    }
    return new Response("{}", { status: 404 });
  }, n);
  n.evm = createEvm({ routerEvmBase: "http://router/evm", apiKey: "test", maxSlippageBps: 5000,
    evmRpc: { base: { http: "http://rpc/base", ws: "" } } }, { fetch, WebSocket: null, pollMs: 2 });
  return n;
}
const ourSwaps = (n) => [...n.mined.values()].filter((t) => t.to && !t.data.startsWith("0x095ea7b3"));

async function evmLimitBuyOn(s, n) {
  n.walletAddr = s.ev.address;
  const USDC = n.QUOTE.outputMint.toLowerCase();
  await s.engine.create({ chain: "base", token: USDC, walletIds: [s.ev.id], slippageBps: 500,
    legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: n.QUOTE.inAmount }] });
  return USDC;
}

describe("N1: EVM 'nonce too low' is no proof the swap never went", () => {
  test("a gateway retried the POST after the swap was mined: its own hash is found, sent once, filled", async () => {
    const n = evmNode({ answer: (t, i) => (i === 1 ? "mine:nonce too low" : "ok") });
    const s = await setup({ evm: n.evm });
    const USDC = await evmLimitBuyOn(s, n);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(ourSwaps(n).length, 1, "one swap mined for one order");
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("another transaction took the nonce: its hash is unknown, so the chain decides, and the order buys once on the next nonce (the other side; held on 0.4.1 too)", async () => {
    const n = evmNode({ answer: (t, i) => (i === 1 ? "foreign:nonce too low" : "ok") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 40 });
    const USDC = await evmLimitBuyOn(s, n);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(ourSwaps(n).length, 1);
    assert.equal(ourSwaps(n)[0].nonce, 1n);
    assert.equal(s.engine.list()[0].status, "filled");
  });
});

describe("N2: Solana 'AlreadyProcessed' is no proof the swap never went", () => {
  test("the preflight found the landed bytes: not a refusal; settled by the saved signature, bought once", async () => {
    const answer = { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction simulation failed: This transaction has already been processed", data: { err: "AlreadyProcessed", logs: [] } } };
    const sol = createSolana({ rpcUrl: "http://sol.rpc", routerBase: "http://router", apiKey: "", priorityMaxLamports: 7 }, { fetch: async () => new Response(JSON.stringify(answer)) });
    let e = null;
    try { await sol.signatureState("1".repeat(64), null); } catch (x) { e = x; }
    assert.ok(e, "rpc() threw");
    assert.notEqual(e.preflightRefused, true, "not a refusal");
    assert.equal(provenNotSent("sol", e), false, "no proof it never left");
    // A real refusal still is one.
    const refused = { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771", data: { err: { InstructionError: [2, { Custom: 6001 }] } } } };
    const sol2 = createSolana({ rpcUrl: "http://sol.rpc", routerBase: "http://router", apiKey: "", priorityMaxLamports: 7 }, { fetch: async () => new Response(JSON.stringify(refused)) });
    let r = null;
    try { await sol2.signatureState("1".repeat(64), null); } catch (x) { r = x; }
    assert.equal(provenNotSent("sol", r), true);

    const s = await setup();
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "100000000" }] });
    s.solana.sendError = e; // the swap landed; the retried send got AlreadyProcessed
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "one buy for one order");
    assert.equal(s.engine.list()[0].status, "filled");
  });
});

describe("N3: a pinned retry of an EVM sell uses the swap's own nonce", () => {
  async function stuckSell(n) {
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 60 });
    n.walletAddr = s.ev.address;
    const USDC = n.QUOTE.inputMint.toLowerCase();
    await s.engine.create({ chain: "base", token: USDC, walletIds: [s.ev.id], slippageBps: 500,
      legs: [{ kind: "limit_sell", metric: "price", value: 1, share: 100 }] });
    s.feed.tick("base", USDC, 1.01);
    await idle(s.engine);
    const [o] = s.engine.list();
    assert.equal(o.status, "unknown", "swap pending, no receipt");
    assert.equal(n.minedCount, 1n, "the approval is mined");
    assert.equal(o.pin.nonce, "1", "pinned to the swap's nonce, not the approval's");
    return { s, o, USDC, oldSwap: [...n.pool.values()][0] };
  }

  test("approval mined, swap pending: arming it again replaces the swap on nonce 1 with a higher fee, and it fills", async () => {
    // approve @0 mined; swap @1 taken by the pool, the RPC answers a timeout; blocks stay full for swaps until the replacement.
    const n = evmNode({ sell: true, mineIf: (t) => t.data.startsWith("0x095ea7b3"), answer: (t, i) => {
      if (i === 3) n.mineIf = () => true; // the replacement goes in: blocks have room again
      return i === 2 ? "request timed out" : "ok";
    } });
    const { s, o, oldSwap } = await stuckSell(n);
    assert.equal(oldSwap.nonce, 1n);
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    const retry = n.sends[2];
    assert.equal(retry.nonce, 1n, "the swap's own nonce");
    assert.ok(retry.tip > oldSwap.tip && retry.maxFee > oldSwap.maxFee, "a higher fee: it replaces the old one");
    assert.ok(!n.mined.has(oldSwap.hash) && !n.pool.has(oldSwap.hash), "the old swap is gone");
    assert.equal(ourSwaps(n).length, 1);
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("the swap it meant to replace lands instead: the order is filled by it, never sold again", async () => {
    const n = evmNode({ sell: true, answer: (t, i) => (i === 2 ? "request timed out" : i === 3 ? "drop" : "ok"), mineIf: (t) => t.data.startsWith("0x095ea7b3") });
    const { s, o, oldSwap } = await stuckSell(n);
    // The replacement is lost on the way; the old swap is mined meanwhile.
    const realMine = n.mineIf;
    n.mineIf = (t) => realMine(t) || (n.sends.length >= 3 && t.hash === oldSwap.hash);
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    for (let i = 0; i < 3; i++) { s.feed.tick("base", n.QUOTE.inputMint.toLowerCase(), 1.01); await idle(s.engine); }
    assert.equal(ourSwaps(n).length, 1, "one sell");
    assert.ok(n.mined.has(oldSwap.hash));
    const done = s.engine.list()[0];
    assert.equal(done.status, "filled");
    assert.equal(done.fill.id, oldSwap.hash, "filled by the swap that landed");
  });
});

// ── v0.4.3 final pass: S1, R3, X, B ────────────────────────────────────────

describe("S1: a dropped sell whose new build needs its approval again still sells", () => {
  test("approve@0 mined, swap@1 dropped, the router asks for the approval again: the approval alone goes on nonce 1, then a fresh swap sells once", async () => {
    // swap@1: the pool takes it, the RPC times out, then it is dropped.
    const n = evmNode({ sell: true, answer: (t, i) => (i === 2 ? "request timed out" : "ok"), mineIf: (t) => t.data.startsWith("0x095ea7b3") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 100, nonceWaitMs: 300 });
    n.walletAddr = s.ev.address;
    const USDC = n.QUOTE.inputMint.toLowerCase();
    await s.engine.create({ chain: "base", token: USDC, walletIds: [s.ev.id], slippageBps: 500,
      legs: [{ kind: "stop_loss", metric: "price", value: 1.05, share: 100 }] });
    s.feed.tick("base", USDC, 1.01);
    for (let i = 0; i < 300 && n.sends.length < 2; i++) await sleep(2);
    for (const [h, t] of n.pool) if (t.nonce === 1n) n.pool.delete(h); // dropped
    n.needApprove = true;
    const realMine = n.mineIf;
    n.mineIf = (t) => realMine(t) || n.sends.length >= 4; // blocks have room again for the fresh swap
    await idle(s.engine);
    for (let i = 0; i < 6 && s.engine.list()[0].status !== "filled"; i++) { s.feed.tick("base", USDC, 1.0); await idle(s.engine); }
    const o = s.engine.list()[0];
    assert.equal(n.sends[2]?.nonce, 1n, "the next send is on the pinned nonce");
    assert.ok(n.sends[2].data.startsWith("0x095ea7b3"), "and it is the approval alone");
    assert.equal(ourSwaps(n).length, 1, "one sell");
    assert.equal(o.status, "filled", o.error ?? "");
    assert.equal(o.fill.nonce, "2", "the fresh swap took the next nonce");
  });
});

describe("R4: a receipt counts once it is NONCE_CONFIRM_BLOCKS deep", () => {
  test("approval-only on nonce 1 mined, then a 1-block reorg puts the old swap@1 there instead: the order is filled by it, one sell only", async () => {
    const isApprove = (t) => t.data.startsWith("0x095ea7b3");
    const st = { swaps: false };
    // swap@1: the pool takes it, the RPC times out; our node then drops it, a builder still holds it.
    const n = evmNode({ sell: true, answer: (t, i) => (i === 2 ? "request timed out" : "ok"), mineIf: (t) => isApprove(t) || st.swaps });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 100, nonceWaitMs: 2000 });
    n.walletAddr = s.ev.address;
    const USDC = n.QUOTE.inputMint.toLowerCase();
    await s.engine.create({ chain: "base", token: USDC, walletIds: [s.ev.id], slippageBps: 500,
      legs: [{ kind: "take_profit", metric: "price", value: 0.95, share: 50 }] });
    s.feed.tick("base", USDC, 1.01);
    for (let i = 0; i < 300 && n.sends.length < 2; i++) await sleep(2);
    let old = null;
    for (const [h, t] of n.pool) if (t.nonce === 1n) { old = [h, t]; n.pool.delete(h); }
    assert.ok(old && !isApprove(old[1]), "swap@1 was sent");
    // A depth-1 reorg: the block holding approval@1 is replaced by one holding the old swap@1.
    let reorged = false;
    const reorg = () => {
      const a = [...n.mined].find(([, t]) => isApprove(t) && t.nonce === 1n);
      if (!a || reorged) return;
      reorged = true;
      n.mined.delete(a[0]);
      n.mined.set(old[0], { ...old[1], minedAt: a[1].minedAt });
    };
    const realMineIf = n.mineIf;
    n.mineIf = (t) => {
      const yes = realMineIf(t);
      // Once approval@1 is mined, the reorg comes at the next read of the wallet's count.
      if (yes && isApprove(t) && t.nonce === 1n) n.onLatest = reorg;
      return yes;
    };
    n.needApprove = true; st.swaps = true;
    await idle(s.engine);
    if (!reorged) { reorg(); await idle(s.engine); }
    for (let i = 0; i < 4 && s.engine.list()[0].status !== "filled"; i++) { s.feed.tick("base", USDC, 1.0); await idle(s.engine); }
    const swaps = [...n.mined.values()].filter((t) => t.to && !isApprove(t)).map((t) => t.nonce);
    assert.ok(reorged);
    assert.deepEqual(swaps, [1n], "one sell for one order");
    const o = s.engine.list()[0];
    assert.equal(o.status, "filled");
    assert.equal(o.fill.id, old[0]);
  });
});

describe("R3: 'another transaction took the nonce' is proven from the block that used it", () => {
  test("S2 replaces S1 and is mined; the node never shows its receipt or hash (an index that lags or no longer covers it): no third swap, `unknown`; once readable, filled by S2", async () => {
    const { n, s, o, USDC } = await stuckBuy({ answer: (t, i) => (i === 1 ? "request timed out" : i === 2 ? "mined" : "ok"), nonceWaitMs: 300 });
    n.lag = 1e9;
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    for (let i = 0; i < 3; i++) { s.feed.tick("base", USDC, 0.99); await idle(s.engine); }
    assert.equal(n.sends.length, 2, "S1, then S2 on the same nonce: no third");
    assert.equal(ourSwaps(n).length, 1, "one buy");
    const left = s.engine.list()[0];
    assert.equal(left.status, "unknown");
    assert.match(left.error, /receipt is not readable yet/);
    n.lag = 0;
    await s.engine.rearm(left.id, { confirmUnknown: true });
    await idle(s.engine);
    const done = s.engine.list()[0];
    assert.equal(done.status, "filled");
    assert.equal(done.fill.id, n.sends[1].hash);
    assert.equal(n.sends.length, 2);
  });

  test("another transaction took the nonce, but the block that used it cannot be read: `unknown`, nothing sent; readable again, it buys once on the next nonce", async () => {
    const n = evmNode({ answer: (t, i) => (i === 1 ? "foreign:request timed out" : "ok") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 40, nonceWaitMs: 300 });
    const USDC = await evmLimitBuyOn(s, n);
    n.noBlocks = true;
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    const left = s.engine.list()[0];
    assert.equal(left.status, "unknown");
    assert.match(left.error, /block that used it could not be read/);
    assert.equal(n.sends.length, 1, "nothing sent on empty receipts alone");
    n.noBlocks = false;
    await s.engine.rearm(left.id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(ourSwaps(n).length, 1, "one buy");
    assert.equal(ourSwaps(n)[0].nonce, 1n);
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("a node without the state of past blocks cannot find that block: `unknown`, nothing sent", async () => {
    const n = evmNode({ answer: (t, i) => (i === 1 ? "foreign:request timed out" : "ok") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 40, nonceWaitMs: 300 });
    const USDC = await evmLimitBuyOn(s, n);
    n.pruned = 0;
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(s.engine.list()[0].status, "unknown");
    assert.equal(n.sends.length, 1);
  });
});

describe("X: an empty Solana status is proof of expiry only where the node can know", () => {
  const LVBH = 300_000_000;
  const SIG = "5".repeat(87);
  /**
   * A node past the blockhash and the slot (height LVBH + 2000 at slot
   * 330_000_400, one block per slot). `history`: what it keeps, `{ low,
   * holes: [[from, to]], landed }` (the slot where SIG landed, if it did).
   */
  function lateNode({ history = null } = {}) {
    const TOP = 330_000_400;
    const heightAt = (slot) => LVBH + 2000 - (TOP - slot);
    const holds = (slot) => history && slot >= history.low && slot <= TOP && !(history.holes ?? []).some(([a, b]) => slot >= a && slot <= b);
    const fetch = async (_url, init) => {
      const { method, params } = JSON.parse(init.body);
      const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
      const no = (message) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message } }));
      if (method === "getEpochInfo") return ok({ blockHeight: heightAt(TOP), absoluteSlot: TOP });
      if (method === "getSignatureStatuses") {
        return ok({ context: { slot: 330_000_500 }, value: params[0].map((x) => {
          const at = x === SIG ? history?.landed : x.startsWith("probe") ? Number(x.slice(5)) : null;
          return at != null && holds(at) ? { slot: at, confirmationStatus: "finalized", err: null } : null;
        }) });
      }
      if (!history) return no("Transaction history is not available from this node");
      if (method === "minimumLedgerSlot") return ok(history.low);
      if (method === "getBlocks") {
        const out = [];
        for (let x = params[0]; x <= params[1]; x++) if (holds(x)) out.push(x);
        return ok(out);
      }
      if (method === "getBlock") return holds(params[0]) ? ok({ blockHeight: heightAt(params[0]), signatures: [`probe${params[0]}`] }) : no("Block not available");
      return no("unexpected");
    };
    return createSolana({ rpcUrl: "http://rpc", routerBase: "http://router", apiKey: "", priorityMaxLamports: 7 }, { fetch });
  }

  test("read 2000 blocks late from a node with no history: `unknown`, not expired", async () => {
    const st = await lateNode().signatureState(SIG, LVBH, 329_998_000);
    assert.equal(st.state, "unknown");
    assert.match(st.why, /history/);
  });

  test("the same read inside the status window (250 slots from the send): expired (the other side; held on 0.4.3 too)", async () => {
    assert.equal((await lateNode().signatureState(SIG, LVBH, 330_000_500 - 250)).state, "expired");
  });

  test("past the window, a node that shows it keeps the history of those slots: expired; one whose ledger starts later: `unknown`", async () => {
    assert.equal((await lateNode({ history: { low: 329_000_000 } }).signatureState(SIG, LVBH, 329_998_000)).state, "expired");
    assert.equal((await lateNode({ history: { low: 329_999_000 } }).signatureState(SIG, LVBH, 329_998_000)).state, "unknown");
    // It landed, and the node holds that slot: the status says so.
    assert.equal((await lateNode({ history: { low: 329_000_000, landed: 329_998_060 } }).signatureState(SIG, LVBH, 329_998_000)).state, "confirmed");
  });

  test("X2: a node with a hole in its ledger after the send (resynced from a newer snapshot): `unknown`, even with the first block after the send there", async () => {
    // It landed at S+60, inside the hole S+21..S+300 (its last valid block is at S+400): this node cannot see it.
    const S = 329_998_000;
    const node = lateNode({ history: { low: 329_000_000, holes: [[S + 21, S + 300]], landed: S + 60 } });
    const st = await node.signatureState(SIG, LVBH, S);
    assert.equal(st.state, "unknown");
    assert.match(st.why, /gap/);
    // The hole reaching past the last valid block: its ledger stops too early.
    const cut = await lateNode({ history: { low: 329_000_000, holes: [[S + 21, S + 900]], landed: S + 60 } }).signatureState(SIG, LVBH, S);
    assert.equal(cut.state, "unknown");
    // A hole past the blockhash's last valid block does not matter.
    const after = lateNode({ history: { low: 329_000_000, holes: [[330_000_000, 330_000_100]] } });
    assert.equal((await after.signatureState(SIG, LVBH, S)).state, "expired");
    // No block listed at the slot read before the send: not sure either.
    const start = lateNode({ history: { low: 329_000_000, holes: [[S, S]] } });
    assert.equal((await start.signatureState(SIG, LVBH, S)).state, "unknown");
  });

  test("X3: a fresh blockhash, an RPC without history, checked as early as allowed: expired inside the status window, not `unknown`", async () => {
    // Sent at slot S with a blockhash 2 blocks old (last valid = height at send + 148); 5% of slots skipped.
    const S = 330_000_000;
    const atSend = LVBH - 148;
    const slotOf = (h) => S + Math.ceil((h - atSend) * 1.05);
    let h = atSend;
    const fetch = async (_url, init) => {
      const { method } = JSON.parse(init.body);
      const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
      if (method === "getEpochInfo") return ok({ blockHeight: h, absoluteSlot: slotOf(h) });
      if (method === "getSignatureStatuses") return ok({ context: { slot: slotOf(h) }, value: [null] });
      if (method === "minimumLedgerSlot") return ok(S + 400); // a plain node: no history of those slots
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: "Transaction history is not available from this node" } }));
    };
    const sol = createSolana({ rpcUrl: "http://rpc", routerBase: "http://router", apiKey: "", priorityMaxLamports: 7 }, { fetch });
    let st;
    for (h = atSend; h < LVBH + 400; h++) {
      st = await sol.signatureState(SIG, LVBH, S);
      if (st.state !== "pending") break;
    }
    assert.equal(st.state, "expired", `first verdict at height ${h} (slot +${slotOf(h) - S}): ${JSON.stringify(st)}`);
    assert.ok(h > LVBH, "never before its last valid height");
  });

  test("in the engine: a buy settled late on such a node is left `unknown`, never bought again", async () => {
    const s = await setup();
    s.solana.autoConfirm = false;
    s.solana.sentSlot = 329_998_000;
    const node = lateNode();
    s.solana.signatureState = (sig, lvbh, sent) => node.signatureState(sig, LVBH, sent);
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500,
      legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "100000000" }] });
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.9);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1, "one buy");
    const o = s.engine.list()[0];
    assert.equal(o.status, "unknown");
    assert.equal(o.tx.sentSlot, 329_998_000, "the slot read before the send is kept");
  });
});

describe("B: an EVM RPC that does not answer batches says what to do, and is found at startup", () => {
  test("no receipt in time on such an RPC: `unknown`, and the message names the setting to change", async () => {
    const { s, n } = await (async () => {
      const n = evmNode({ mineIf: () => false, answer: (t, i) => (i === 1 ? "request timed out" : "ok") });
      n.noBatches = true;
      const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 40, nonceWaitMs: 100 });
      const USDC = await evmLimitBuyOn(s, n);
      s.feed.tick("base", USDC, 0.99);
      await idle(s.engine);
      return { s, n };
    })();
    const o = s.engine.list()[0];
    assert.equal(o.status, "unknown");
    assert.match(o.error, /set EVM_RPC_URL_BASE to an RPC that answers batches/);
    assert.equal(n.sends.length, 1);
  });

  test("the startup check tells each chain apart: ok, no batches, unreachable", async () => {
    const yes = evmNode();
    const no = evmNode();
    no.noBatches = true;
    assert.equal(typeof yes.evm.checkBatches, "function", "a batch check exists");
    assert.equal((await yes.evm.checkBatches(["base"])).base.state, "ok");
    const c = (await no.evm.checkBatches(["base"])).base;
    assert.equal(c.state, "no_batches");
    assert.match(c.message, /EVM_RPC_URL_BASE/);
    assert.equal(no.evm.batchChecks().base.state, "no_batches", "kept for the settings page");
    const down = createEvm({ routerEvmBase: "http://router/evm", apiKey: "test", maxSlippageBps: 5000, evmRpc: { base: { http: "http://rpc/base", ws: "" } } },
      { fetch: async () => { throw new Error("connect ECONNREFUSED"); }, WebSocket: null, pollMs: 2 });
    assert.equal((await down.checkBatches(["base"])).base.state, "unreachable");
  });
});

describe("P: Permit2 allowances are short-lived", () => {
  test("an expiration past 30 minutes (here: never) is refused; the router's own (a minute) passes", () => {
    const QUOTE_SELL = fixture("evm-quote-sell.json");
    const owner = `0x${"11".repeat(20)}`;
    const pad = (h) => h.replace(/^0x/, "").padStart(64, "0");
    const amount = BigInt(QUOTE_SELL.inAmount);
    const build = (expiration) => {
      const b = structuredClone(fixture("evm-swap-sell.json"));
      const [approve] = b.setupTransactions;
      b.spender = PERMIT2;
      b.setupTransactions = [
        { ...approve, data: `0x095ea7b3${pad(PERMIT2)}${pad(amount.toString(16))}` },
        { ...approve, to: PERMIT2, data: `0x87517c45${pad(QUOTE_SELL.inputMint)}${pad(QUOTE_SELL.router)}${pad(amount.toString(16))}${pad(expiration.toString(16))}` },
      ];
      for (const tx of [...b.setupTransactions, b.swapTransaction]) tx.from = owner;
      return b;
    };
    const now = Date.now();
    const at = (exp) => checkedTransactions(build(exp), { quote: QUOTE_SELL, owner, chainId: 8453, now });
    assert.throws(() => at(2n ** 48n - 1n), /lasts too long/);
    assert.throws(() => at(BigInt(Math.floor(now / 1000) + 31 * 60)), /lasts too long/);
    assert.equal(at(BigInt(Math.floor(now / 1000) + 60)).length, 3);
  });
});

// ── v0.4.2 re-check: R1, R2, and the nonce rule as one ─────────────────────

/** An EVM limit buy whose first swap the pool takes while the RPC answers a timeout: it ends `unknown`. */
async function stuckBuy({ answer, ...opts } = {}) {
  const n = evmNode({ mineIf: () => false, answer: answer ?? ((t, i) => (i === 1 ? "request timed out" : "ok")) });
  const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 60, ...opts });
  const USDC = await evmLimitBuyOn(s, n);
  s.feed.tick("base", USDC, 0.99);
  await idle(s.engine);
  const [o] = s.engine.list();
  assert.equal(o.status, "unknown", "no receipt: unknown");
  return { n, s, o, USDC, s1: [...n.pool.keys()][0] };
}

describe("R1: a swap mined while the engine looks is seen as mined, not as a used nonce", () => {
  test("armed again by hand; S1 is mined right as the nonce count is read: filled by S1, nothing more sent", async () => {
    const { n, s, o, USDC, s1 } = await stuckBuy();
    // The block with S1 comes in during the look, right as the mined count is
    // read; from then on blocks have room for anything sent.
    n.onLatest = () => { n.mineHash(s1); n.mineIf = () => true; };
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(ourSwaps(n).length, 1, "one buy for one order");
    assert.equal(n.sends.length, 1, "nothing sent after S1");
    const done = s.engine.list()[0];
    assert.equal(done.status, "filled");
    assert.equal(done.fill.id, s1);
  });
});

describe("R2: the order's latest swap is looked up too, and a lagging node is waited for", () => {
  test("S2 replaces S1 and is mined; the node answering lags 3 blocks: no third swap, filled by S2", async () => {
    const { n, s, o, USDC } = await stuckBuy({ answer: (t, i) => (i === 1 ? "request timed out" : i === 2 ? "mined" : "ok") });
    n.lag = 3;
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(n.sends.length, 2, "S1, then S2 on the same nonce: no third");
    assert.equal(n.sends[1].nonce, 0n);
    assert.equal(ourSwaps(n).length, 1);
    const done = s.engine.list()[0];
    assert.equal(done.status, "filled");
    assert.equal(done.fill.id, n.sends[1].hash);
  });
});

describe("R: restart and re-arm by hand under the same rule", () => {
  test("restart while sending: S1 was mined, the node lags; the new server finds S1, sends nothing", async () => {
    const n = evmNode({ mineIf: () => false, answer: (t, i) => (i === 1 ? "request timed out" : "ok") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 10_000 });
    const USDC = await evmLimitBuyOn(s, n);
    s.feed.tick("base", USDC, 0.99);
    await until(() => n.sends.length === 1 && s.engine.list()[0].status === "sending", "S1 sent");
    n.lag = 3;
    n.mineHash(n.sends[0].hash);
    const again = await s.restart({ evmConfirmTimeoutMs: 60 });
    await idle(again);
    s.feed.tick("base", USDC, 0.99);
    await idle(again);
    assert.equal(n.sends.length, 1, "nothing sent again");
    assert.equal(again.list()[0].status, "filled");
    assert.equal(again.list()[0].fill.id, n.sends[0].hash);
  });

  test("restart while sending: another transaction took the nonce; once that holds blocks later, the order buys once on the next nonce (the other side; held on 0.4.2 too)", async () => {
    const n = evmNode({ mineIf: () => false, answer: (t, i) => (i === 1 ? "foreign:request timed out" : "ok") });
    const s = await setup({ evm: n.evm, evmConfirmTimeoutMs: 10_000 });
    const USDC = await evmLimitBuyOn(s, n);
    s.feed.tick("base", USDC, 0.99);
    await until(() => n.sends.length === 1 && s.engine.list()[0].status === "sending", "S1 sent");
    n.mineIf = () => true;
    const again = await s.restart({ evmConfirmTimeoutMs: 60 });
    await idle(again);
    s.feed.tick("base", USDC, 0.99);
    await idle(again);
    assert.equal(ourSwaps(n).length, 1, "one buy");
    assert.equal(ourSwaps(n)[0].nonce, 1n);
    assert.equal(again.list()[0].status, "filled");
  });

  test("armed again by hand after S1 was mined, the node lags: it waits for the node, finds S1, sends nothing", async () => {
    const { n, s, o, USDC, s1 } = await stuckBuy();
    n.lag = 3;
    n.mineHash(s1);
    n.mineIf = () => true;
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(n.sends.length, 1);
    assert.equal(s.engine.list()[0].status, "filled");
    assert.equal(s.engine.list()[0].fill.id, s1);
  });

  test("armed again by hand, the nonce is used, and the RPC cannot answer one batch: not sure, so unknown again, nothing sent", async () => {
    const { n, s, o, USDC, s1 } = await stuckBuy({ nonceWaitMs: 30 });
    n.lag = 1000; // S1 never shows on this node
    n.noBatches = true;
    n.mineHash(s1);
    await s.engine.rearm(o.id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(n.sends.length, 1, "nothing sent");
    const u = s.engine.list()[0];
    assert.equal(u.status, "unknown");
    assert.deepEqual(u.pin.sends.map((x) => x.hash), [s1], "the pin is kept");
  });

  test("the pin keeps every swap sent on its nonce: after ten replacements the first one lands, and fills the order", async () => {
    const { n, s, o, USDC, s1 } = await stuckBuy();
    const first = n.pool.get(s1);
    let id = o.id;
    for (let i = 0; i < 10; i++) {
      await s.engine.rearm(id, { confirmUnknown: true });
      await idle(s.engine);
      assert.equal(s.engine.list()[0].status, "unknown", `replacement ${i + 1} still pending`);
    }
    assert.equal(n.sends.length, 11);
    assert.ok(n.sends.every((x) => x.nonce === 0n), "all on nonce 0");
    assert.equal(s.engine.list()[0].pin.sends.length, 11);
    // The very first swap is the one that gets mined (another node's pool kept it).
    for (const k of [...n.pool.keys()]) n.pool.delete(k);
    n.pool.set(s1, first);
    n.mineHash(s1);
    await s.engine.rearm(id, { confirmUnknown: true });
    await idle(s.engine);
    s.feed.tick("base", USDC, 0.99);
    await idle(s.engine);
    assert.equal(n.sends.length, 11, "nothing more sent");
    assert.equal(s.engine.list()[0].status, "filled");
    assert.equal(s.engine.list()[0].fill.id, s1);
  });
});

describe("R: the nonce rule, as one table", () => {
  test("landed, reverted, pending, open, prove, wait and taken (count first, every swap of the pin, the block that used the nonce)", async () => {
    const { nonceVerdict, pinOf, NONCE_CONFIRM_BLOCKS: K } = await import("../server/orders/model.mjs");
    const pin = { nonce: "7", sends: [{ hash: "0xa", tx: { id: "0xa" } }, { hash: "0xb", tx: { id: "0xb" } }], fee: null, freeAt: null };
    const snap = (mined, a, b, extra = {}) => ({ block: 100, mined: String(mined), sends: [{ hash: "0xa", state: a }, { hash: "0xb", state: b }], ...extra });
    const v = (p, sn, pr) => nonceVerdict(p, sn, pr).verdict;
    // One of them on chain: that one decides, whatever the count.
    assert.equal(v(pin, snap(8, "gone", "confirmed")), "landed");
    assert.equal(nonceVerdict(pin, snap(8, "confirmed", "gone")).send.hash, "0xa", "the oldest counts too");
    // Reverted: only once the node is K blocks past its block (a reorg could still drop it).
    const rev = (at) => ({ block: 100, mined: "8", sends: [{ hash: "0xa", state: "reverted", block: at }, { hash: "0xb", state: "gone" }] });
    assert.equal(v(pin, rev(100 - K)), "reverted");
    assert.equal(v(pin, rev(100 - K + 1)), "wait");
    assert.equal(v(pin, rev(null)), "wait", "no block in its receipt: not sure how deep");
    // The nonce still free: in the pool, or not known.
    assert.equal(v(pin, snap(7, "gone", "pending")), "pending");
    assert.equal(v(pin, snap(7, "gone", "gone")), "open");
    // The nonce used, no receipt of any of them: empty receipts prove nothing, the block that used it does.
    assert.equal(v(pin, snap(8, "gone", "gone")), "prove");
    assert.equal(v(pin, snap(8, "gone", "gone", { block: 500 })), "prove", "however long ago");
    // That block holds one of its swaps: its receipt decides; none readable yet, wait.
    assert.equal(nonceVerdict(pin, snap(8, "gone", "gone"), { block: 90, hash: "0xB", status: "0x1" }).send.hash, "0xb");
    assert.equal(v(pin, snap(8, "gone", "gone"), { block: 90, hash: "0xb", status: "0x0" }), "reverted");
    assert.equal(v(pin, snap(8, "gone", "gone"), { block: 100 - K + 1, hash: "0xb", status: "0x0" }), "wait");
    assert.equal(v(pin, snap(8, "gone", "gone"), { block: 90, hash: "0xb", status: null }), "wait");
    // Another transaction: taken once the node is K blocks past that block.
    const other = { block: 100, hash: `0x${"c".repeat(64)}`, status: null };
    assert.equal(v(pin, snap(8, "gone", "gone", { block: 100 + K - 1 }), other), "wait");
    assert.equal(v(pin, snap(8, "gone", "gone", { block: 100 + K }), other), "taken");
    // Its own approval, sent alone on the pinned nonce: its receipt names the block, taken once K deep.
    const ownSnap = (at) => ({ block: 100, mined: "8", sends: [{ hash: "0xa", state: "gone" }, { hash: "0xb", state: "gone" }, { hash: "0xap", state: "confirmed", block: at }] });
    assert.equal(nonceVerdict(pin, ownSnap(100 - K), null, K, ["0xap"]).verdict, "taken");
    assert.equal(nonceVerdict(pin, ownSnap(100 - K + 1), null, K, ["0xap"]).verdict, "wait");
    assert.equal(nonceVerdict(pin, ownSnap(100 - K), null, K, []).verdict, "prove", "not ours: the block that used it decides");
    // A swap of the pin not looked up: never sure.
    assert.equal(v(pin, { block: 200, mined: "8", sends: [{ hash: "0xa", state: "gone" }] }, other), "wait");
    // Pins of 0.4.1 and 0.4.2 read into the one shape, the swap's own nonce.
    const old = pinOf({ chain: "base", pin: { nonce: "1", prevHash: "0xb", prevNonce: "2", fee: null, prevTx: { id: "0xb" }, earlier: [{ hash: "0xa", tx: { id: "0xa" } }] } });
    assert.deepEqual([old.nonce, old.sends.map((x) => x.hash)], ["2", ["0xb", "0xa"]]);
  });
});
