/**
 * The order engine (server/orders/): what fires an order, and that it never
 * fires twice — a burst of ticks, a restart before or after signing, a lock
 * in the middle, a cancel racing a trigger, refused and unanswered sends.
 *
 * A real vault in a temporary folder; the chain, the routers and the market
 * feed are fakes with the shapes of server/solana.mjs, server/evm.mjs,
 * server/quotes.mjs and server/market-feed.mjs. Nothing touches a network.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault, VAULT_FILE } from "../server/vault.mjs";
import { QuoteBook } from "../server/quotes.mjs";
import { tokenKey } from "../server/market-feed.mjs";
import { createOrderEngine, provenNotSent } from "../server/orders/engine.mjs";
import { MAX_ATTEMPTS, NATIVE_COINS, checkOrderRequest, sellAmount, triggers } from "../server/orders/model.mjs";

const KDF = { N: 1 << 10, r: 8, p: 1 };
const PW = "correct horse battery";
const TOKEN = "4XXhTmR83SzyGZ7rN8c34BC7HrPHUc9qh2ErY88VUzwM";
const EVM_TOKEN = "0x4ed4e862860bed51a9570b96d89af5e1b0efefed";
const CHAINS = ["sol", "eth", "bsc", "base"];

let dir;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "trade-ui-orders-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** What the chains' coins cost in these tests (the feed's wrapped-coin ticks). */
const COIN_USD = { sol: 200, eth: 2000, bsc: 600, base: 2000 };
/** Token decimals in these tests: 6 on Solana, 18 on EVM. */
const DECIMALS = { sol: 6, evm: 18 };

function fakeFeed() {
  const ev = new EventEmitter();
  const held = new Map();
  const last = new Map();
  for (const [chain, usd] of Object.entries(COIN_USD)) {
    const k = tokenKey(chain, NATIVE_COINS[chain].wrapped);
    last.set(k, { chain, token: NATIVE_COINS[chain].wrapped, key: k, priceUsd: usd, marketCapUsd: null, time: Date.now(), kind: "snapshot" });
  }
  return {
    held,
    state: "live",
    get size() { return held.size; },
    retain(chain, token) {
      const k = tokenKey(chain, token);
      held.set(k, (held.get(k) ?? 0) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = held.get(k) - 1;
        if (n <= 0) held.delete(k);
        else held.set(k, n);
      };
    },
    last: (chain, token) => last.get(tokenKey(chain, token)) ?? null,
    on(e, fn) { ev.on(e, fn); return () => ev.off(e, fn); },
    ticks: [],
    tick(chain, token, priceUsd, marketCapUsd = null) {
      const t = { chain, token, key: tokenKey(chain, token), priceUsd, marketCapUsd, time: Date.now(), kind: "tick" };
      last.set(t.key, t);
      this.ticks.push(t);
      ev.emit("tick", t);
    },
  };
}

const locked = () => Object.assign(new Error("Locked: enter your password"), { code: "locked", status: 401 });

/** server/solana.mjs's swap, step by step: build (held by `gate`), the
 *  unlock check, sign, beforeSend, send. */
function fakeSolana({ balance = 1000n } = {}) {
  const s = {
    balance,
    builds: 0,
    sends: 0,
    sent: [],
    gate: null,
    afterCheck: null,
    sendError: null,
    hangAfterSave: false,
    states: [],
    async tokenBalance() { return s.balance; },
    async mintDecimals() { return DECIMALS.sol; },
    async swap(wallet, { quote }, { stillUnlocked, beforeSend }) {
      s.builds += 1;
      const n = s.builds;
      if (s.gate) await s.gate;
      if (!stillUnlocked()) throw locked();
      s.afterCheck?.();
      const signature = `sig${n}`;
      await beforeSend({ signature, lastValidBlockHeight: 1000 });
      if (s.hangAfterSave) return new Promise(() => {});
      s.sends += 1;
      if (s.sendError) {
        const e = s.sendError;
        s.sendError = s.sendErrorOnce ? null : e;
        throw e;
      }
      s.sent.push({ signature, quote });
      if (quote.inputMint === TOKEN) s.balance -= BigInt(quote.inAmount);
      return { signature };
    },
    async signatureState() { return s.states.shift() ?? { state: "confirmed" }; },
  };
  return s;
}

/**
 * What a router would quote for `amount` at the token's last price on the
 * feed (`priceOf`): coin and token converted at COIN_USD, `factor` times
 * worse for the order (a bad route) when set.
 */
function priceQuote(chain, { inputIsCoin, amount, priceUsd, factor = 1 }) {
  const coinDec = NATIVE_COINS[chain].decimals;
  const tokDec = chain === "sol" ? DECIMALS.sol : DECIMALS.evm;
  const coinUsd = COIN_USD[chain];
  const a = Number(amount);
  const out = inputIsCoin
    ? ((a / 10 ** coinDec) * coinUsd) / priceUsd / factor * 10 ** tokDec
    : ((a / 10 ** tokDec) * priceUsd) / coinUsd / factor * 10 ** coinDec;
  const raw = BigInt(Math.max(1, Math.floor(out))).toString();
  return { outAmount: raw, otherAmountThreshold: ((BigInt(raw) * 95n) / 100n).toString() };
}

function fakeQuotes(priceOf = () => 1) {
  const book = new QuoteBook();
  const asked = [];
  const q = {
    book,
    asked,
    factor: 1,
    async quote(sp) {
      const p = Object.fromEntries(sp);
      asked.push(p);
      const inputIsCoin = p.inputMint === NATIVE_COINS.sol.wrapped;
      const quote = { inputMint: p.inputMint, outputMint: p.outputMint, inAmount: p.amount, routePlan: [{}],
        ...priceQuote("sol", { inputIsCoin, amount: p.amount, priceUsd: priceOf("sol"), factor: q.factor }) };
      return { status: 200, body: { ...quote, quoteToken: book.put(quote) } };
    },
  };
  return q;
}

function fakeEvm({ balance = 1000n } = {}) {
  const book = new QuoteBook();
  const e = {
    book,
    balanceRaw: balance,
    sent: [],
    confirms: [],
    async balance() { return { raw: e.balanceRaw.toString(), decimals: DECIMALS.evm }; },
    async quote(sp) {
      const q = Object.fromEntries(sp);
      const inputIsCoin = q.inputMint === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
      const quote = { inAmount: q.amount, ...priceQuote(q.chain, { inputIsCoin, amount: q.amount, priceUsd: e.priceOf(q.chain) }) };
      return { status: 200, body: { ...quote, quoteToken: book.put({ evm: true, chain: q.chain, quote }) } };
    },
    async swap(wallet, kept, { stillUnlocked, beforeSend }) {
      if (!stillUnlocked()) throw locked();
      const hashes = [`0x${"a".repeat(64)}`, `0x${String(e.sent.length + 1).padStart(64, "0")}`];
      await beforeSend({ hashes, nonce: "1" });
      e.sent.push({ hashes, kept });
      return { hash: hashes[1] };
    },
    async confirm() {
      const next = e.confirms.shift();
      if (next instanceof Error) throw next;
      return next ?? { status: "confirmed", block: 1 };
    },
    // One node's batch: its block, the mined count, each swap's state
    // (the swaps stay in the pool unless a test says otherwise).
    block: 100,
    mined: "0",
    states: {},
    blocks: {},
    async nonceSnapshot(chain, address, hashes) {
      e.block += 1;
      return { batch: true, block: e.block, mined: e.mined, sends: hashes.map((hash) => ({ hash, state: e.states[hash] ?? "pending", block: e.blocks[hash] ?? null })) };
    },
  };
  return e;
}

async function setup({ solana = fakeSolana(), evm = fakeEvm(), rearmDelayMs = 0, vault } = {}) {
  let v = vault;
  let sol = null;
  let ev = null;
  if (!v) {
    v = new Vault({ dir, kdf: KDF });
    await v.create(PW);
    [sol] = await v.generate("sol");
    [ev] = await v.generate("evm");
  } else {
    [sol] = v.list().filter((w) => w.family === "sol");
    [ev] = v.list().filter((w) => w.family === "evm");
  }
  const feed = fakeFeed();
  // The router quotes at the token's last price on the feed.
  const priceOf = (chain) => {
    const t = [...feed.ticks].reverse().find((x) => x.chain === chain && x.key !== tokenKey(chain, NATIVE_COINS[chain].wrapped));
    return t?.priceUsd ?? 1;
  };
  const quotes = fakeQuotes(priceOf);
  if (evm && !evm.priceOf) evm.priceOf = priceOf;
  const engine = createOrderEngine({
    vault: v, feed, solana, quotes, evm, chains: CHAINS, maxSlippageBps: 5000,
    confirmPollMs: 1, rearmDelayMs, log: () => {},
  });
  await engine.resume();
  return { vault: v, feed, quotes, solana, evm, engine, sol, ev };
}

/** Until `cond` holds. A step takes as long as the disk takes to save it: a
 *  wait that gave up and went on would judge the engine too early. */
async function until(cond) {
  for (let i = 0; i < 2000; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error(`never happened: ${cond}`);
}

/** Until no run or settle is in progress. */
async function idle(engine) {
  for (let i = 0; i < 2000; i++) {
    await new Promise((r) => setTimeout(r, 2));
    if (engine.busy === 0) {
      await new Promise((r) => setTimeout(r, 5));
      if (engine.busy === 0) return;
    }
  }
  throw new Error("the engine never went idle");
}

const limitBuy = (walletId, value = 1, extra = {}) => ({
  chain: "sol", token: TOKEN, walletIds: [walletId], slippageBps: 500,
  legs: [{ kind: "limit_buy", metric: "price", value, amountRaw: "100000000" }], ...extra,
});

const onDisk = async (id) => {
  const v = new Vault({ dir, kdf: KDF });
  await v.unlock(PW);
  const o = v.records("orders").find((x) => x.id === id);
  v.lock();
  return o;
};

describe("orders fire once", () => {
  test("a burst of ticks fires an order exactly once", async () => {
    const s = await setup();
    const [o] = await s.engine.create(limitBuy(s.sol.id, 1));
    // The token, and the chain's coin that prices the router's quotes.
    assert.deepEqual([...s.feed.held.keys()].sort(), [`sol:${TOKEN}`, `sol:${NATIVE_COINS.sol.wrapped}`].sort());
    s.feed.tick("sol", TOKEN, 1.5);
    assert.equal(s.solana.builds, 0, "above the limit: no buy");
    for (let i = 0; i < 50; i++) s.feed.tick("sol", TOKEN, 0.9);
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 50; i++) s.feed.tick("sol", TOKEN, 0.8);
    await idle(s.engine);
    for (let i = 0; i < 20; i++) s.feed.tick("sol", TOKEN, 0.7);
    await idle(s.engine);
    assert.equal(s.solana.builds, 1);
    assert.equal(s.solana.sent.length, 1);
    const done = s.engine.list().find((x) => x.id === o.id);
    assert.equal(done.status, "filled");
    assert.equal(done.fill.id, "sig1");
    assert.equal(done.hit.value, 0.9);
    assert.equal(s.quotes.asked[0].amount, "100000000");
    assert.equal(s.quotes.asked[0].slippageBps, "500");
    assert.equal(s.quotes.asked[0].inputMint, "So11111111111111111111111111111111111111112");
    assert.equal((await onDisk(o.id)).status, "filled");
    assert.equal(s.feed.size, 0, "nothing left to watch");
  });

  test("a restart after signing looks the order up on chain and never sends it again", async () => {
    const first = fakeSolana();
    first.hangAfterSave = true; // the process dies between the save and the send
    const a = await setup({ solana: first });
    const [o] = await a.engine.create(limitBuy(a.sol.id, 1));
    a.feed.tick("sol", TOKEN, 0.5);
    await until(async () => (await onDisk(o.id)).status === "sending");
    assert.equal((await onDisk(o.id)).status, "sending");
    assert.equal((await onDisk(o.id)).tx.id, "sig1");

    const second = fakeSolana();
    second.states = [{ state: "pending" }, { state: "confirmed" }];
    const v = new Vault({ dir, kdf: KDF });
    await v.unlock(PW);
    const b = await setup({ solana: second, vault: v });
    await idle(b.engine);
    for (let i = 0; i < 10; i++) b.feed.tick("sol", TOKEN, 0.5);
    await idle(b.engine);
    assert.equal(second.builds, 0, "never built or sent again");
    assert.equal(b.engine.list()[0].status, "filled");
  });

  test("a restart before signing arms the order again, and it fires once", async () => {
    const first = fakeSolana();
    first.gate = new Promise(() => {}); // stuck in the router's build when the process dies
    const a = await setup({ solana: first });
    const [o] = await a.engine.create(limitBuy(a.sol.id, 1));
    a.feed.tick("sol", TOKEN, 0.5);
    await until(async () => (await onDisk(o.id)).status === "triggered");
    assert.equal((await onDisk(o.id)).status, "triggered");

    const second = fakeSolana();
    const v = new Vault({ dir, kdf: KDF });
    await v.unlock(PW);
    const b = await setup({ solana: second, vault: v });
    assert.equal(b.engine.list()[0].status, "active");
    for (let i = 0; i < 10; i++) b.feed.tick("sol", TOKEN, 0.5);
    await idle(b.engine);
    assert.equal(second.sent.length, 1);
    assert.equal(b.engine.list()[0].status, "filled");
  });

  test("a cancel while the router builds wins: nothing is sent", async () => {
    const solana = fakeSolana();
    let release;
    solana.gate = new Promise((r) => { release = r; });
    const s = await setup({ solana });
    const [o] = await s.engine.create(limitBuy(s.sol.id, 1));
    s.feed.tick("sol", TOKEN, 0.5);
    await until(() => s.engine.list()[0].status === "triggered");
    const c = await s.engine.cancel(o.id);
    assert.equal(c.status, "cancelled");
    release();
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    assert.equal(solana.sends, 0);
    assert.equal(s.engine.list()[0].status, "cancelled");
  });

  test("an order being sent cannot be cancelled; one that is over can be removed", async () => {
    const solana = fakeSolana();
    solana.hangAfterSave = true;
    const s = await setup({ solana });
    const [o] = await s.engine.create(limitBuy(s.sol.id, 1));
    s.feed.tick("sol", TOKEN, 0.5);
    await until(() => s.engine.list()[0].status === "sending");
    await assert.rejects(s.engine.cancel(o.id), (e) => e.code === "already_sent" && e.status === 409);
    await assert.rejects(s.engine.remove(o.id), (e) => e.code === "not_final");
    const [o2] = await s.engine.create(limitBuy(s.sol.id, 0.1));
    await s.engine.cancel(o2.id);
    await s.engine.remove(o2.id);
    assert.equal(s.engine.list().length, 1);
  });
});

describe("a locked vault signs nothing", () => {
  test("a lock while the router builds: nothing signed or sent; at unlock it is armed again", async () => {
    const solana = fakeSolana();
    let release;
    solana.gate = new Promise((r) => { release = r; });
    const s = await setup({ solana });
    const [o] = await s.engine.create(limitBuy(s.sol.id, 1));
    s.feed.tick("sol", TOKEN, 0.5);
    // Wait for the run to reach the router's build (it prices the quote first).
    await until(() => solana.builds > 0);
    // What Auth#lock does: the key goes, then the engine stops.
    s.vault.lock();
    s.engine.lock();
    release();
    await idle(s.engine);
    assert.equal(solana.sends, 0);
    assert.equal(s.feed.size, 0, "a locked engine watches nothing");
    await assert.rejects(async () => s.engine.list(), (e) => e.code === "locked" && e.status === 401);
    await assert.rejects(s.engine.create(limitBuy(s.sol.id)), (e) => e.code === "locked");
    for (let i = 0; i < 10; i++) s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    assert.equal(solana.builds, 1);

    solana.gate = null;
    await s.vault.unlock(PW);
    await s.engine.resume();
    assert.equal(s.engine.list()[0].status, "active");
    // The last price the feed had is judged at once.
    await idle(s.engine);
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    assert.equal(solana.sent.length, 1);
    assert.equal(s.engine.list().find((x) => x.id === o.id).status, "filled");
  });

  test("a lock between the unlock check and the save: the save fails and nothing is sent", async () => {
    const solana = fakeSolana();
    const s = await setup({ solana });
    await s.engine.create(limitBuy(s.sol.id, 1));
    solana.afterCheck = () => s.vault.lock();
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    assert.equal(solana.sends, 0);
    s.engine.lock();
    await s.vault.unlock(PW);
    await s.engine.resume();
    assert.equal(s.engine.list()[0].status, "active", "it was only triggered: armed again");
    await idle(s.engine); // the last price fires it again: let that finish before cleanup
  });
});

describe("sends that do not fill", () => {
  test("a send the RPC refused arms the order again, and fails after the last attempt", async () => {
    const solana = fakeSolana();
    // The preflight's own refusal (-32002 with the simulation's error): proof
    // nothing was forwarded.
    solana.sendError = Object.assign(new Error("Transaction simulation failed"), { code: "rpc", status: 422, rpcCode: -32002, preflightRefused: true });
    const s = await setup({ solana });
    await s.engine.create(limitBuy(s.sol.id, 1));
    for (let i = 1; i <= MAX_ATTEMPTS + 2; i++) {
      s.feed.tick("sol", TOKEN, 0.5);
      await idle(s.engine);
    }
    const o = s.engine.list()[0];
    assert.equal(o.status, "failed");
    assert.equal(o.attempts, MAX_ATTEMPTS);
    assert.equal(solana.sends, MAX_ATTEMPTS);
    assert.match(o.error, /simulation failed/);
    // Armed again by hand: a fresh count.
    solana.sendError = null;
    const re = await s.engine.rearm(o.id);
    assert.equal(re.attempts, 0);
    await idle(s.engine);
    assert.equal(s.engine.list()[0].status, "filled");
  });

  test("an unanswered send is looked up: expired arms it again, then it fills, never sent twice at once", async () => {
    const solana = fakeSolana();
    solana.sendError = Object.assign(new Error("The Solana RPC is unreachable"), { code: "rpc", status: 502 });
    solana.sendErrorOnce = true;
    solana.states = [{ state: "pending" }, { state: "expired" }];
    const s = await setup({ solana });
    await s.engine.create(limitBuy(s.sol.id, 1));
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    // Expired: armed again, and the last price (still past the limit) fires
    // it once more after the pause; the second send comes only after the
    // first one's expiry was read.
    const o = s.engine.list()[0];
    assert.equal(o.status, "filled");
    assert.equal(o.attempts, 2);
    assert.equal(solana.sends, 2);
    assert.equal(solana.states.length, 0, "pending, then expired, before the second send");
  });

  test("failed on chain (slippage): armed again", async () => {
    const solana = fakeSolana();
    solana.states = [{ state: "failed", err: { InstructionError: [3, { Custom: 6001 }] } }];
    const s = await setup({ solana });
    await s.engine.create(limitBuy(s.sol.id, 1));
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    // Armed again; the last price still holds after the pause: the second try fills.
    assert.equal(s.engine.list()[0].status, "filled");
    assert.equal(s.engine.list()[0].attempts, 2);
    assert.equal(solana.sends, 2);
  });

  test("a removed wallet, or nothing to sell: failed at once, no retry", async () => {
    const solana = fakeSolana({ balance: 0n });
    const s = await setup({ solana });
    await s.engine.create({ chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 500, legs: [{ kind: "limit_sell", metric: "price", value: 2, share: 100 }] });
    s.feed.tick("sol", TOKEN, 2.5);
    await idle(s.engine);
    assert.equal(s.engine.list()[0].status, "failed");
    assert.match(s.engine.list()[0].error, /Nothing to sell/);
    const [buy] = await s.engine.create(limitBuy(s.sol.id, 1));
    await s.vault.remove(s.sol.id);
    s.feed.tick("sol", TOKEN, 0.5);
    await idle(s.engine);
    const b = s.engine.list().find((x) => x.id === buy.id);
    assert.equal(b.status, "failed");
    assert.match(b.error, /no longer in the vault/);
    assert.equal(solana.builds, 0);
  });
});

describe("take-profit and stop-loss levels", () => {
  test("shares of the position: half at the first take-profit, then the stop sells the rest and closes the group", async () => {
    const solana = fakeSolana({ balance: 1000n });
    const s = await setup({ solana });
    const made = await s.engine.create({
      chain: "sol", token: TOKEN, walletIds: [s.sol.id], slippageBps: 1500,
      legs: [
        { kind: "take_profit", metric: "price", value: 2, share: 50 },
        { kind: "take_profit", metric: "price", value: 3, share: 50 },
        { kind: "stop_loss", metric: "price", value: 0.5, share: 100 },
      ],
    });
    assert.equal(new Set(made.map((o) => o.groupId)).size, 1);
    s.feed.tick("sol", TOKEN, 1.2);
    await idle(s.engine);
    assert.equal(solana.builds, 0);
    s.feed.tick("sol", TOKEN, 2.1);
    await idle(s.engine);
    assert.equal(solana.sent[0].quote.inAmount, "500");
    assert.equal(solana.sent[0].quote.outputMint, "So11111111111111111111111111111111111111112");
    s.feed.tick("sol", TOKEN, 0.4);
    await idle(s.engine);
    assert.equal(solana.sent[1].quote.inAmount, "500", "the whole rest");
    const by = Object.fromEntries(s.engine.list().map((o) => [`${o.kind}:${o.trigger.value}`, o]));
    assert.equal(by["take_profit:2"].status, "filled");
    assert.equal(by["stop_loss:0.5"].status, "filled");
    assert.equal(by["stop_loss:0.5"].fill.pct, 100);
    assert.equal(by["take_profit:3"].status, "cancelled");
    s.feed.tick("sol", TOKEN, 3.5);
    await idle(s.engine);
    assert.equal(solana.sent.length, 2);
  });

  test("market cap triggers read the market cap, not the price", async () => {
    const s = await setup();
    await s.engine.create({ ...limitBuy(s.sol.id), legs: [{ kind: "limit_buy", metric: "mcap", value: 50_000, amountRaw: "1000" }] });
    s.feed.tick("sol", TOKEN, 0.00001, null);
    s.feed.tick("sol", TOKEN, 0.00001, 60_000);
    await idle(s.engine);
    assert.equal(s.solana.builds, 0);
    s.feed.tick("sol", TOKEN, 0.00001, 49_000);
    await idle(s.engine);
    assert.equal(s.solana.sent.length, 1);
  });
});

describe("EVM chains", () => {
  test("a limit sell on Base: hashes saved before sending, revert arms it again, no receipt ends unknown", async () => {
    const evm = fakeEvm({ balance: 1000n });
    evm.confirms = [Object.assign(new Error("reverted"), { code: "reverted" }), Object.assign(new Error("Not confirmed yet"), { code: "timeout" })];
    // The first swap's receipt: reverted in block 101; it counts once the node is 5 blocks past it.
    const first = `0x${"1".padStart(64, "0")}`;
    evm.states[first] = "reverted";
    evm.blocks[first] = 101;
    const s = await setup({ evm });
    const [o] = await s.engine.create({ chain: "base", token: EVM_TOKEN.toUpperCase().replace("0X", "0x"), walletIds: [s.ev.id], slippageBps: 300, legs: [{ kind: "limit_sell", metric: "price", value: 0.01, share: 25 }] });
    assert.equal(o.token, EVM_TOKEN);
    s.feed.tick("base", EVM_TOKEN, 0.02);
    await idle(s.engine);
    // Reverted: armed again, and the last price fires it once more; no
    // receipt for that one, and the RPC still holds it: unknown.
    assert.equal(evm.sent[0].kept.quote.inAmount, "250");
    assert.equal(evm.sent.length, 2);
    const u = s.engine.list()[0];
    assert.equal(u.status, "unknown");
    assert.equal(u.tx.id, evm.sent[1].hashes[1]);
    // The swap's own nonce is kept (approval on 1, swap on 2): arming it
    // again replaces the swap rather than adding one.
    assert.equal(u.pin.nonce, "2");
    assert.deepEqual(u.pin.sends.map((x) => x.hash), [evm.sent[1].hashes[1]], "the reverted swap's pin was closed; this one starts its own");
    // Unknown may have landed: armed again only once the user says they checked.
    await assert.rejects(s.engine.rearm(o.id), (e) => e.code === "check_first");
    const re = await s.engine.rearm(o.id, { confirmUnknown: true });
    assert.equal(re.status, "active");
  });

  test("an EVM order needs an EVM wallet, and a Solana one a Solana wallet", async () => {
    const s = await setup();
    await assert.rejects(s.engine.create({ ...limitBuy(s.ev.id) }), /not a Solana wallet/);
    await assert.rejects(s.engine.create({ ...limitBuy(s.sol.id), chain: "base", token: EVM_TOKEN }), /not an EVM wallet/);
  });
});

describe("the rules, pure", () => {
  test("which way each kind fires", () => {
    const t = (priceUsd) => ({ priceUsd, marketCapUsd: null });
    const o = (kind, value) => ({ kind, trigger: { metric: "price", value } });
    assert.equal(triggers(o("limit_buy", 1), t(1)), true);
    assert.equal(triggers(o("limit_buy", 1), t(1.01)), false);
    assert.equal(triggers(o("stop_loss", 1), t(0.99)), true);
    assert.equal(triggers(o("limit_sell", 1), t(0.99)), false);
    assert.equal(triggers(o("take_profit", 1), t(1)), true);
    assert.equal(triggers(o("take_profit", 1), { priceUsd: null, marketCapUsd: 5 }), false);
  });

  test("shares of a position", () => {
    assert.deepEqual(sellAmount(1000n, 50, 0), { amount: 500n, pct: 50 });
    assert.deepEqual(sellAmount(500n, 50, 50), { amount: 500n, pct: 100 });
    assert.deepEqual(sellAmount(750n, 100, 25), { amount: 750n, pct: 100 });
    assert.equal(sellAmount(900n, 30, 10).amount, 300n);
    assert.equal(sellAmount(0n, 50, 0).amount, 0n);
    assert.equal(sellAmount(10n ** 30n, 100, 0).amount, 10n ** 30n);
  });

  test("what a request may ask", () => {
    const wallets = [{ id: "w_1", family: "sol" }, { id: "w_2", family: "evm" }];
    const ctx = { chains: CHAINS, wallets, maxSlippageBps: 2000 };
    const base = { chain: "sol", token: TOKEN, walletIds: ["w_1"], slippageBps: 500, legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "1" }] };
    assert.equal(checkOrderRequest(base, ctx).legs.length, 1);
    assert.throws(() => checkOrderRequest({ ...base, slippageBps: 2500 }, ctx), (e) => e.code === "slippage_cap");
    assert.throws(() => checkOrderRequest({ ...base, chain: "moon" }, ctx), /Unknown chain/);
    assert.throws(() => checkOrderRequest({ ...base, token: "So11111111111111111111111111111111111111112" }, ctx), /not the chain's coin/);
    assert.throws(() => checkOrderRequest({ ...base, walletIds: ["w_1", "w_1"] }, ctx), /twice/);
    assert.throws(() => checkOrderRequest({ ...base, legs: [{ kind: "limit_buy", metric: "price", value: 1, amountRaw: "0" }] }, ctx), /how much/);
    assert.throws(() => checkOrderRequest({ ...base, legs: [{ kind: "stop_loss", metric: "price", value: 1, share: 101 }] }, ctx), /between 0 and 100/);
    assert.throws(() => checkOrderRequest({ ...base, legs: [{ kind: "stop_loss", metric: "volume", value: 1, share: 1 }] }, ctx), /price or market cap/);
    assert.throws(() => checkOrderRequest({ ...base, legs: [...base.legs, { kind: "stop_loss", metric: "price", value: 1, share: 1 }] }, ctx), /separately/);
    assert.throws(() => checkOrderRequest({ ...base, legs: [{ kind: "limit_buy", metric: "price", value: Infinity, amountRaw: "1" }] }, ctx), /trigger value/);
  });

  test("which send errors prove nothing went out", () => {
    // Solana: only the preflight's refusal; any other error body may have been forwarded.
    assert.equal(provenNotSent("sol", { code: "rpc", status: 422, rpcCode: -32002, preflightRefused: true }), true);
    assert.equal(provenNotSent("sol", { code: "rpc", status: 422, rpcCode: -32603, preflightRefused: false }), false);
    assert.equal(provenNotSent("sol", { code: "rpc", status: 422 }), false);
    assert.equal(provenNotSent("sol", { code: "rpc", status: 502 }), false);
    assert.equal(provenNotSent("base", { code: "rpc", status: 422, maybeSent: false }), true);
    assert.equal(provenNotSent("base", { code: "rpc", status: 422, maybeSent: true }), false);
  });
});

describe("the vault keeps the orders encrypted", () => {
  test("nothing about an order is readable in the file, and it survives a lock", async () => {
    const s = await setup();
    await s.engine.create(limitBuy(s.sol.id, 1));
    const text = await fs.readFile(path.join(dir, VAULT_FILE), "utf8");
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes("limit_buy"));
    s.vault.lock();
    s.engine.lock();
    await s.vault.unlock(PW);
    await s.engine.resume();
    assert.equal(s.engine.list().length, 1);
  });
});
