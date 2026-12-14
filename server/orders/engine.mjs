/**
 * The order engine: limit buys and sells, take-profits and stop-losses that
 * this server fires on its own, with the wallets of the vault.
 *
 * What fires an order: the API's live `token` channel (server/market-feed.mjs),
 * a tick after every trade, never a poll. What it trades with: the same path
 * as a manual swap — the router's quote (server/quotes.mjs, server/evm.mjs),
 * built for the wallet, the build checked, signed with the vault's key and
 * sent (server/solana.mjs, server/evm.mjs).
 *
 * Never twice. An order fires only through two vault writes that each check
 * the status they move from (server/orders/model.mjs):
 *
 *   1. active → triggered, with a fresh run id: a second tick, a second
 *      claim or a cancel in between finds it no longer active. In memory a
 *      claimed set also keeps a second run of the same order from starting.
 *   2. triggered → sending, same run id, with the signed transaction's
 *      signature or hashes, after signing and before sending (the swap path's
 *      `beforeSend`). If the order was cancelled, claimed by another run, or
 *      the vault locked, this write fails and nothing is sent.
 *
 * After a stop (restart or lock) a triggered order goes back to active
 * (nothing of it was signed); a sending one is looked up on chain by its
 * saved signature or hash and never sent again. A send whose answer does not
 * prove it never left (see `provenNotSent`) is settled on chain too: it arms
 * again only once the chain shows it cannot land (Solana: expired past
 * EXPIRY_MARGIN_BLOCKS). EVM: every swap of an order joins its pin (one
 * nonce, every swap signed on it) before it is sent, a retry signs on that
 * nonce or not at all, and whether a swap landed or the nonce went to
 * another transaction is decided in one place, `resolveNonce`, by the rule
 * in model.mjs `nonceVerdict`; in doubt the order is `unknown`, pin kept.
 *
 * Before signing, the router's quote must trade on the right side of the
 * trigger (model.mjs `fillPriceOk`), priced with the chain's coin from the
 * same feed. Ticks are only judged while the feed is live: it forgets its
 * prices when the socket drops.
 *
 * Locked: the vault's key is gone, so nothing can sign, and the orders
 * themselves are encrypted in the vault: the engine stops watching and
 * starts again at the next unlock, from the saved statuses.
 */
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { MAX_FEED_TOKENS, tokenKey } from "../market-feed.mjs";
import {
  FINAL, MAX_ATTEMPTS, NATIVE_COINS, OrderError, backoffMs, checkOrderRequest, fillPriceOk, groupSold,
  isBuy, metricOf, nonceVerdict, pinOf, publicOrder, sellAmount, siblingInFlight, swapSides, triggers,
} from "./model.mjs";

const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString("hex")}`;

/** A try that did not fill. `retry`: the order may arm again (up to MAX_ATTEMPTS). */
export class NotFilled extends Error {
  constructor(message, { retry = true } = {}) {
    super(message);
    this.retry = retry;
  }
}

const textOf = (e) => (e instanceof Error ? e.message : String(e));
const isLocked = (e) => e && typeof e === "object" && e.code === "locked";

/** A run that a lock overtook: it neither signs nor writes. */
class StaleRun extends Error {
  constructor() {
    super("Locked: enter your password");
    this.code = "locked";
  }
}

/**
 * A send error that proves the transaction did not go out. Anything else
 * (a gateway's error body, a timeout, no answer) may have been forwarded:
 * the chain decides.
 */
export function provenNotSent(chain, e) {
  if (!e || typeof e !== "object") return false;
  // Solana: the preflight simulation refused it (-32002 with its error).
  if (chain === "sol") return e.code === "rpc" && e.preflightRefused === true;
  // EVM: the pool refused the swap itself (nonce too low, underpriced…).
  return e.code === "rpc" && e.maybeSent === false;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

/**
 * @param {{
 *   vault: import("../vault.mjs").Vault,
 *   feed: ReturnType<typeof import("../market-feed.mjs").createMarketFeed>,
 *   solana: ReturnType<typeof import("../solana.mjs").createSolana>,
 *   quotes: ReturnType<typeof import("../quotes.mjs").createQuotes>,
 *   evm: ReturnType<typeof import("../evm.mjs").createEvm>,
 *   chains: string[],
 *   maxSlippageBps: number,
 *   now?: () => number,
 *   confirmPollMs?: number,
 *   rearmDelayMs?: number,
 *   evmConfirmTimeoutMs?: number,
 *   nonceWaitMs?: number,
 *   unknownAfterMs?: number,
 *   log?: (m: string) => void,
 * }} deps
 */
export function createOrderEngine(deps) {
  const { vault, feed, solana, quotes, evm, chains, maxSlippageBps } = deps;
  const now = deps.now ?? Date.now;
  const confirmPollMs = deps.confirmPollMs ?? 1500;
  const rearmDelayMs = deps.rearmDelayMs ?? 3000;
  const evmConfirmTimeoutMs = deps.evmConfirmTimeoutMs ?? 120_000;
  /** EVM: how long to keep reading a used nonce before leaving the order `unknown`. */
  const nonceWaitMs = deps.nonceWaitMs ?? 120_000;
  /** Solana without a last valid block height: unknown after this long. */
  const unknownAfterMs = deps.unknownAfterMs ?? 180_000;
  const log = deps.log ?? ((m) => console.log(`[trade-ui] orders: ${m}`));

  const events = new EventEmitter();
  /** The vault's orders as last written, by id. Empty while locked. */
  let mirror = new Map();
  /** Orders with a run in progress in this process. */
  const claimed = new Set();
  /** Settles in progress, by order id. */
  const settling = new Set();
  /** chain:token → the feed's release. */
  const watching = new Map();
  let running = false;
  /** Bumped by every lock: work of an older epoch neither signs nor writes. */
  let epoch = 0;
  let stop = new AbortController();

  function refresh() {
    mirror = vault.unlocked ? new Map(vault.records("orders").map((o) => [o.id, o])) : new Map();
    syncWatch();
    events.emit("orders");
  }

  async function update(fn) {
    const out = await vault.updateRecords("orders", fn);
    refresh();
    return out;
  }

  /** Change order `id` when `pred` holds for it, in one vault write. */
  function move(id, pred, patch) {
    return update((list) => {
      const o = list.find((x) => x.id === id);
      if (!o || !pred(o)) return false;
      patch(o);
      o.updatedAt = now();
      return true;
    });
  }

  function syncWatch() {
    const want = new Map();
    if (running) {
      for (const o of mirror.values()) {
        if (o.status !== "active" && o.status !== "triggered") continue;
        want.set(tokenKey(o.chain, o.token), o);
        // The chain's coin, to price the router's quotes (fillPriceOk).
        const coin = NATIVE_COINS[o.chain];
        if (coin) want.set(tokenKey(o.chain, coin.wrapped), { chain: o.chain, token: coin.wrapped });
      }
    }
    for (const [k, release] of watching) {
      if (!want.has(k)) {
        release();
        watching.delete(k);
      }
    }
    for (const [k, o] of want) {
      if (watching.has(k)) continue;
      try {
        watching.set(k, feed.retain(o.chain, o.token));
      } catch (e) {
        log(`cannot watch ${k}: ${textOf(e)}`);
      }
    }
  }

  // ── triggers ──────────────────────────────────────────────────────────

  function onTick(tick) {
    if (!running) return;
    for (const o of mirror.values()) {
      if (o.status !== "active" || claimed.has(o.id)) continue;
      if (tokenKey(o.chain, o.token) !== tick.key) continue;
      if (o.retryAfter && now() < o.retryAfter) continue;
      if (!triggers(o, tick)) continue;
      // Another level of its group is on its way: the balance it would read
      // is about to change. The next tick (or that level's fill) judges it.
      if (siblingInFlight([...mirror.values()], o)) continue;
      // Synchronous: the next tick of this burst sees it claimed.
      claimed.add(o.id);
      run(o.id, tick)
        .catch((e) => log(`${o.id}: ${textOf(e)}`))
        .finally(() => claimed.delete(o.id));
    }
  }
  feed.on("tick", onTick);

  /** Judge the feed's last price of a token: only a live feed has one worth judging. */
  function judgeLast(chain, token) {
    if (!running || feed.state !== "live") return;
    const t = feed.last(chain, token);
    if (t) onTick(t);
  }

  /** Judge again once an order's pause is over (a quiet token may not tick). */
  function judgeAfter(o, ms) {
    const t = setTimeout(() => judgeLast(o.chain, o.token), Math.max(0, ms) + 5);
    t.unref?.();
  }

  // ── what a quote costs, in USD ─────────────────────────────────────────

  const decimalsKept = new Map();
  async function tokenDecimals(o) {
    const k = tokenKey(o.chain, o.token);
    if (decimalsKept.has(k)) return decimalsKept.get(k);
    const d = o.chain === "sol"
      ? await solana.mintDecimals(o.token)
      : (await evm.balance(o.chain, null, o.token)).decimals;
    decimalsKept.set(k, d);
    return d;
  }

  /** Refuse to sign a quote on the wrong side of the trigger (an outlier tick). */
  async function checkFillPrice(o, quote) {
    const coin = NATIVE_COINS[o.chain];
    if (!coin) throw new NotFilled("No coin price for this chain", { retry: false });
    const coinUsd = feed.last(o.chain, coin.wrapped)?.priceUsd ?? null;
    if (coinUsd == null) throw new NotFilled(`Waiting for the price of the chain's coin`);
    let td;
    try {
      td = await tokenDecimals(o);
    } catch (e) {
      throw new NotFilled(`Could not read the token's decimals: ${textOf(e)}`);
    }
    const r = fillPriceOk(o, quote, { coinUsd, coinDecimals: coin.decimals, tokenDecimals: td, hit: o.hit });
    if (!r.ok) {
      const p = (v) => (v == null ? "?" : `$${Number(v.toPrecision(5))}`);
      throw new NotFilled(`The router's price ${p(r.priceUsd)} is past the order's ${p(r.limitUsd)}: waiting`);
    }
  }

  // ── one run: claim, quote, build, sign, send ──────────────────────────

  async function amountOf(o, wallet) {
    if (isBuy(o.kind)) return { amount: BigInt(o.amountRaw), pct: null };
    let balance;
    try {
      balance = o.chain === "sol"
        ? await solana.tokenBalance(wallet.address, o.token)
        : BigInt((await evm.balance(o.chain, wallet.address, o.token)).raw ?? "0");
    } catch (e) {
      throw new NotFilled(`Could not read the balance: ${textOf(e)}`);
    }
    const { amount, pct } = sellAmount(balance, o.share, groupSold([...mirror.values()], o));
    if (amount <= 0n) throw new NotFilled("Nothing to sell: the wallet holds none of this token", { retry: false });
    return { amount, pct };
  }

  /** The router's quote, kept by the same books as a manual swap's. */
  async function quoteFor(o, amount) {
    const { input, output } = swapSides(o);
    const params = { inputMint: input, outputMint: output, amount: amount.toString(), slippageBps: String(o.slippageBps) };
    let out;
    try {
      out = o.chain === "sol"
        ? await quotes.quote(new URLSearchParams({ ...params, swapMode: "ExactIn" }))
        : await evm.quote(new URLSearchParams({ ...params, chain: o.chain }));
    } catch (e) {
      // A query the router would refuse (slippage cap, bad token): no retry.
      throw new NotFilled(`Quote refused: ${textOf(e)}`, { retry: false });
    }
    if (out.status !== 200) {
      const b = out.body ?? {};
      const why = typeof b.error === "object" ? b.error?.message : b.reason || b.error;
      throw new NotFilled(`No quote: ${why || `router answered ${out.status}`}`);
    }
    const kept = (o.chain === "sol" ? quotes.book : evm.book).get(out.body.quoteToken);
    if (!kept) throw new NotFilled("The quote expired before the build");
    return { kept, quote: o.chain === "sol" ? kept : kept.quote };
  }

  async function run(id, tick) {
    const ep = epoch;
    const runId = newId("r");
    const start = mirror.get(id);
    if (!start) return;
    const claimedNow = await move(id, (o) => o.status === "active" && epoch === ep, (o) => {
      o.status = "triggered";
      o.run = runId;
      o.hit = { value: metricOf(o.trigger, tick), priceUsd: tick.priceUsd, marketCapUsd: tick.marketCapUsd, at: now() };
      o.error = null;
    });
    if (!claimedNow) return;
    const o = mirror.get(id);
    const ofRun = (x) => x.run === runId && (x.status === "triggered" || x.status === "sending");
    let sent = false;
    let wallet = null;
    try {
      try {
        wallet = vault.get(o.walletId);
      } catch {
        throw new NotFilled("Its wallet is no longer in the vault", { retry: false });
      }
      // An EVM retry of a send that may still be in the pool: first what
      // became of it, then the same nonce.
      let pinned = null;
      if (o.chain !== "sol" && o.pin) {
        pinned = await pinnedRetry(o, wallet.address, runId);
        if (pinned === "done") return;
      }
      const { amount, pct } = await amountOf(o, wallet);
      const { kept, quote } = await quoteFor(o, amount);
      await checkFillPrice(o, quote);
      const stillUnlocked = () => running && epoch === ep && vault.unlocked;
      const beforeSend = async (signed) => {
        const ok = await move(id, (x) => x.status === "triggered" && x.run === runId && epoch === ep, (x) => {
          x.status = "sending";
          x.attempts = (x.attempts ?? 0) + 1;
          if (signed.approvalsOnly) {
            // EVM: only the approvals, from the pinned nonce on (evm.mjs
            // signAndSend). Once the first one is mined the pinned nonce is
            // used up by it, and the order sells afresh (settleOnce).
            const pin = pinOf(x);
            if (!pin || pin.nonce !== signed.nonce) throw new NotFilled("Its approval was signed on another nonce than its pin: not sent");
            x.tx = {
              id: signed.hashes[0],
              approvals: signed.hashes,
              approvalsOnly: true,
              nonce: signed.nonce,
              fee: signed.fee ?? null,
              sentAt: now(),
            };
            return;
          }
          x.tx = {
            id: signed.signature ?? signed.hashes[signed.hashes.length - 1],
            approvals: signed.hashes ? signed.hashes.slice(0, -1) : [],
            lastValidBlockHeight: signed.lastValidBlockHeight ?? null,
            sentSlot: signed.sentSlot ?? null,
            nonce: signed.nonce ?? null,
            fee: signed.fee ?? null,
            sentAt: now(),
            inAmount: quote.inAmount,
            outAmount: quote.outAmount,
            minOut: quote.otherAmountThreshold,
            pct,
          };
          // EVM: the swap joins its order's pin before it is sent. A pin lists
          // every swap ever signed on its nonce (see nonceVerdict).
          if (signed.hashes) {
            const nonce = (BigInt(signed.nonce) + BigInt(signed.hashes.length - 1)).toString();
            const pin = x.pin ? pinOf(x) : null; // a stored pin only, not one made of the tx just set
            if (pin && pin.nonce !== nonce) throw new NotFilled("Signed on another nonce than its earlier swaps: not sent");
            const sends = (pin?.sends ?? []).filter((s) => s.hash !== x.tx.id);
            x.pin = { nonce, sends: [...sends, { hash: x.tx.id, tx: x.tx }], fee: x.tx.fee, freeAt: pin?.freeAt ?? null };
          }
        });
        if (!ok) {
          // A lock overtook this run: nothing is sent, and it is armed again.
          if (epoch !== ep) throw new StaleRun();
          throw new NotFilled("Cancelled before it was sent", { retry: false });
        }
        sent = true;
      };
      if (o.chain === "sol") {
        await solana.swap(wallet, { quote: kept, priorityFeeLamports: o.priorityFeeLamports ?? undefined }, { stillUnlocked, beforeSend });
      } else {
        await evm.swap(wallet, kept, { stillUnlocked, beforeSend, nonce: pinned?.nonce ?? undefined, bumpFrom: pinned?.bumpFrom ?? undefined });
      }
    } catch (e) {
      if (!sent || provenNotSent(o.chain, e)) {
        await notFilled(id, ofRun, e, { ep, signed: sent });
        return;
      }
      // Signed and maybe sent: only the chain can tell. Settled below.
      log(`${id}: send answered "${textOf(e)}": looking it up on chain`);
    } finally {
      wallet?.secret?.fill(0);
    }
    await settle(id, ep);
  }

  /**
   * EVM: what became of an order's pinned nonce, by the one rule
   * (model.mjs nonceVerdict), used wherever it is decided: settling a send
   * (a send error that proves nothing lands here too), before a retry or an
   * order armed again by hand, and after a restart. Reads the chain with
   * evm.nonceSnapshot (count first, then every swap of the pin, the latest
   * included); a used nonce with no receipt of its swaps is settled by the
   * block that used it (evm.nonceProof), never by empty receipts. Reads
   * again while the verdict is "wait", up to nonceWaitMs. → the verdict, or
   * `{ verdict: "unsure", why }`: then the caller leaves the order
   * `unknown`, pin kept.
   */
  async function resolveNonce(id, address, alive) {
    const deadline = now() + nonceWaitMs;
    let lastProof = null;
    for (;;) {
      const o = mirror.get(id);
      const pin = pinOf(o);
      if (!pin) return { verdict: "unsure", why: "its nonce is not known" };
      // An approval the order sent alone on the pinned nonce: read with its swaps.
      const own = o.tx?.approvalsOnly && o.tx.id && String(o.tx.nonce) === String(pin.nonce) ? [o.tx.id] : [];
      const hashes = [...pin.sends.map((s) => s.hash), ...own];
      let v;
      try {
        const snap = await evm.nonceSnapshot(o.chain, address, hashes);
        if (BigInt(snap.mined) <= BigInt(pin.nonce) && Number.isInteger(snap.block) && snap.block > (pin.freeAt ?? -1)) {
          // Seen free at this block: where the search for the block that
          // uses it starts.
          await move(id, (x) => pinOf(x)?.nonce === pin.nonce, (x) => {
            x.pin = { ...pinOf(x), freeAt: snap.block };
          }).catch((e) => log(`${id}: could not save the pin: ${textOf(e)}`));
        }
        v = nonceVerdict(pin, snap, null, undefined, own);
        if (v.verdict === "prove") {
          try {
            // Read again on every pass: a reorg may have moved it.
            const lo = lastProof ? lastProof.block - 1 : pin.freeAt ?? null;
            lastProof = await evm.nonceProof(o.chain, address, pin.nonce, { lo, hi: snap.block, hashes });
            v = nonceVerdict(pin, snap, lastProof, undefined, own);
          } catch (e) {
            lastProof = null;
            v = { verdict: "wait", why: `its nonce was used, and the block that used it could not be read (${textOf(e)})` };
          }
        }
      } catch (e) {
        v = { verdict: "wait", why: `the chain could not be read (${textOf(e)})` };
      }
      if (v.verdict !== "wait") return v;
      if (!alive() || now() >= deadline) {
        return { verdict: "unsure", why: v.why ?? "none of its swaps could be looked up yet" };
      }
      await sleep(confirmPollMs, stop.signal);
    }
  }

  /** One of the pin's swaps landed: the order is filled by it. */
  async function filledByPin(id, pred, landed) {
    const ok = await move(id, pred, (x) => {
      x.status = "filled";
      x.fill = { ...(landed.send.tx ?? { id: landed.send.hash }), block: landed.block, at: now() };
      x.pin = null;
      x.error = null;
    });
    if (ok) await afterFill(id);
  }

  /**
   * Before an EVM run of an order with a pin (a retry, an order armed again
   * by hand, one left by a restart): landed → filled ("done"); reverted or
   * taken → no pin (null), a fresh send; pending or open → the same nonce,
   * fee raised; unsure → `unknown` ("done"), nothing sent.
   */
  async function pinnedRetry(o, address, runId) {
    const ofRun = (x) => x.status === "triggered" && x.run === runId;
    const v = await resolveNonce(o.id, address, () => running && mirror.get(o.id)?.run === runId);
    if (v.verdict === "landed") {
      await filledByPin(o.id, ofRun, v);
      return "done";
    }
    if (v.verdict === "reverted" || v.verdict === "taken") {
      await move(o.id, ofRun, (x) => { x.pin = null; });
      return null;
    }
    const pin = pinOf(mirror.get(o.id));
    if (v.verdict === "pending" || v.verdict === "open") return { nonce: pin.nonce, bumpFrom: pin.fee ?? null };
    await move(o.id, ofRun, (x) => {
      x.status = "unknown";
      x.run = null;
      x.error = `Not sent again: ${v.why}. Check the explorer, then arm it again`;
    });
    return "done";
  }

  /**
   * A try that did not fill: armed again or failed. Tries that signed count
   * against MAX_ATTEMPTS (counted when signed); one that signed nothing (the
   * router or the RPC down, a price out of bounds) arms again after a
   * growing pause, for as long as the trigger holds.
   * `opts.ep`: the run's epoch; `opts.pin`: undefined keeps the order's pin.
   */
  async function notFilled(id, pred, e, { ep = epoch, signed = true, pin } = {}) {
    if (ep !== epoch) {
      // A lock came in between. Locked still: resume() arms it again.
      // Unlocked again already (resume() left it to this run): arm it now.
      if (!vault.unlocked || !running) return;
      try {
        const ok = await move(id, (x) => pred(x) && x.status === "triggered", (x) => {
          x.status = "active";
          x.run = null;
        });
        if (ok) judgeLast(mirror.get(id).chain, mirror.get(id).token);
      } catch (err) {
        log(`${id}: could not arm again: ${textOf(err)}`);
      }
      return;
    }
    if (isLocked(e) || !vault.unlocked) return; // stays triggered: armed again at unlock
    const retry = !(e instanceof NotFilled) || e.retry;
    let pause = 0;
    try {
      const ok = await move(id, pred, (x) => {
        x.error = textOf(e);
        x.tx = null;
        if (pin !== undefined) x.pin = pin;
        if (!signed) x.failures = (x.failures ?? 0) + 1;
        if (retry && (x.attempts ?? 0) < MAX_ATTEMPTS) {
          x.status = "active";
          x.run = null;
          pause = signed ? rearmDelayMs : backoffMs(rearmDelayMs, x.failures);
          x.retryAfter = now() + pause;
        } else {
          x.status = "failed";
        }
      });
      const o = mirror.get(id);
      // Signed tries are capped; unsigned ones are not, so they wait for a
      // pause (or the next tick) rather than loop on a price that holds.
      if (ok && o?.status === "active" && (signed || pause > 0)) judgeAfter(o, pause);
    } catch (err) {
      log(`${id}: could not save "${textOf(e)}": ${textOf(err)}`);
    }
  }

  // ── after the send: what the chain says ───────────────────────────────

  async function filled(id, txId, extra = {}) {
    const ok = await move(id, (x) => x.status === "sending" && x.tx?.id === txId, (x) => {
      x.status = "filled";
      x.fill = { ...x.tx, ...extra, at: now() };
      x.pin = null;
      x.error = null;
    });
    if (ok) await afterFill(id);
  }

  /**
   * A level of a group filled: the group closes when its wallet holds none
   * of the token any more (read from the chain, not added up from shares);
   * then the other levels are judged on the last price.
   */
  async function afterFill(id) {
    const o = mirror.get(id);
    if (!o || isBuy(o.kind) || !o.groupId) return;
    let balance = null;
    try {
      const w = vault.list().find((x) => x.id === o.walletId);
      if (w) {
        balance = o.chain === "sol"
          ? await solana.tokenBalance(w.address, o.token)
          : BigInt((await evm.balance(o.chain, w.address, o.token)).raw ?? "0");
      }
    } catch (e) {
      log(`${id}: could not read the balance after the fill: ${textOf(e)}`);
    }
    if (balance === 0n) {
      await update((list) => {
        for (const x of list) {
          if (x.groupId === o.groupId && x.id !== id && x.status === "active") {
            x.status = "cancelled";
            x.error = "The position was sold by another level";
            x.updatedAt = now();
          }
        }
      });
    }
    judgeLast(o.chain, o.token);
  }

  function settle(id, ep) {
    if (settling.has(id)) return Promise.resolve();
    settling.add(id);
    return settleOnce(id, ep)
      .catch((e) => log(`${id}: ${textOf(e)}`))
      .finally(() => settling.delete(id));
  }

  async function settleOnce(id, ep) {
    const o = mirror.get(id);
    if (!o || o.status !== "sending" || !o.tx?.id) return;
    const txId = o.tx.id;
    const isSending = (x) => x.status === "sending" && x.tx?.id === txId;
    const alive = () => running && epoch === ep;
    if (o.chain === "sol") {
      while (alive()) {
        let st;
        try {
          st = await solana.signatureState(txId, o.tx.lastValidBlockHeight, o.tx.sentSlot ?? null);
        } catch {
          st = { state: "pending" };
        }
        if (!alive()) return;
        if (st.state === "confirmed") return filled(id, txId);
        if (st.state === "failed") return notFilled(id, isSending, new NotFilled(`Failed on chain: ${JSON.stringify(st.err)}`));
        if (st.state === "expired") return notFilled(id, isSending, new NotFilled("Did not land before its blockhash expired"));
        if (st.state === "unknown") {
          // Its blockhash expired, but the RPC cannot show it did not land.
          return move(id, isSending, (x) => {
            x.status = "unknown";
            x.error = `Sent, outcome not certain (${st.why}): check the explorer before placing it again`;
          });
        }
        if (o.tx.lastValidBlockHeight == null && now() - o.tx.sentAt > unknownAfterMs) {
          return move(id, isSending, (x) => {
            x.status = "unknown";
            x.error = "Sent, but not seen on chain: check the explorer before placing it again";
          });
        }
        await sleep(confirmPollMs, stop.signal);
      }
      return;
    }
    let late = null;
    if (o.tx.approvalsOnly) {
      // Only approvals went, the first on the pinned nonce. Its receipt
      // (reverted or not) is not enough: until it is NONCE_CONFIRM_BLOCKS
      // deep, a reorg could drop it and land an earlier swap of the order on
      // that nonce. The rule decides: "taken" (by the approval) only that deep.
      try {
        await evm.confirm(o.chain, txId, { timeoutMs: evmConfirmTimeoutMs, signal: stop.signal });
      } catch (e) {
        if (!alive() || e?.code === "gone") return;
        late = e?.code === "reverted" ? null : e;
      }
      if (!alive()) return;
    } else {
      try {
        const r = await evm.confirm(o.chain, txId, { timeoutMs: evmConfirmTimeoutMs, signal: stop.signal });
        if (alive()) await filled(id, txId, { block: r.block ?? null });
        return;
      } catch (e) {
        if (!alive() || e?.code === "gone") return;
        // Reverted: the rule decides too, once the receipt is deep enough.
        late = e;
      }
    }
    // No receipt in time: the rule decides (model.mjs nonceVerdict).
    const w = vault.list().find((x) => x.id === o.walletId);
    const v = w ? await resolveNonce(id, w.address, alive) : { verdict: "unsure", why: "its wallet is no longer in the vault" };
    if (!alive()) return;
    if (v.verdict === "landed") return filledByPin(id, isSending, v);
    if (v.verdict === "reverted") return notFilled(id, isSending, new NotFilled("Reverted on chain (slippage or price moved)"), { pin: null });
    if (v.verdict === "taken") {
      const why = o.tx.approvalsOnly
        ? "Its pinned nonce went to its own approval, so its earlier swap can no longer land: it trades afresh"
        : "Its nonce went to another transaction: none of its swaps can land";
      return notFilled(id, isSending, new NotFilled(why), { pin: null });
    }
    // Dropped from the pool, nonce still free: try again, on that nonce.
    if (v.verdict === "open") return notFilled(id, isSending, new NotFilled("Dropped from the pool before it was mined"));
    // Still in the pool, or not certain: it may land. Arming it again (asked
    // of the user) replaces it on its nonce, or finds it landed.
    await move(id, isSending, (x) => {
      x.status = "unknown";
      x.error = v.verdict === "pending"
        ? `Sent, but no receipt yet (${textOf(late)}): check the explorer before placing it again`
        : `Sent, outcome not certain (${v.why}): check the explorer before placing it again`;
    });
  }

  // ── lock and unlock ───────────────────────────────────────────────────

  /** The vault opened: load the orders and watch again. */
  async function resume() {
    if (running || !vault.unlocked) return;
    running = true;
    stop = new AbortController();
    const ep = epoch;
    try {
      // Nothing of a triggered order was signed (signing comes after the
      // move to sending): it is armed again, unless a run of it is still in
      // this process (its next vault write decides).
      await vault.updateRecords("orders", (list) => {
        for (const o of list) {
          if (o.status === "triggered" && !claimed.has(o.id)) {
            o.status = "active";
            o.run = null;
            o.updatedAt = now();
          }
        }
      });
    } catch (e) {
      log(`could not load the orders: ${textOf(e)}`);
    }
    if (epoch !== ep) return;
    refresh();
    for (const o of mirror.values()) if (o.status === "sending") void settle(o.id, ep);
    // Quiet tokens: judge the last price the feed already has (live only).
    for (const k of watching.keys()) {
      const [chain, token] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
      judgeLast(chain, token);
    }
  }

  /** The vault locked (or the server stops): stop at once. */
  function lock() {
    epoch += 1;
    running = false;
    stop.abort();
    mirror = new Map();
    syncWatch();
    events.emit("orders");
  }

  // ── what the browser asks ─────────────────────────────────────────────

  function need() {
    if (!running || !vault.unlocked) throw new OrderError("locked", "Locked: enter your password", 401);
  }

  function list() {
    need();
    return [...mirror.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicOrder);
  }

  async function create(body) {
    need();
    const req = checkOrderRequest(body, { chains, wallets: vault.list(), maxSlippageBps });
    const key = tokenKey(req.chain, req.token);
    if (!watching.has(key) && feed.size >= MAX_FEED_TOKENS) {
      throw new OrderError("too_many_tokens", "Orders and alerts already watch as many tokens as the feed allows");
    }
    const at = now();
    const made = [];
    for (const walletId of req.walletIds) {
      const groupId = isBuy(req.legs[0].kind) ? null : newId("g");
      for (const leg of req.legs) {
        made.push({
          id: newId("o"),
          ...leg,
          chain: req.chain,
          token: req.token,
          symbol: req.symbol,
          walletId,
          groupId,
          slippageBps: req.slippageBps,
          priorityFeeLamports: req.priorityFeeLamports,
          status: "active",
          attempts: 0,
          failures: 0,
          retryAfter: 0,
          run: null,
          pin: null,
          hit: null,
          tx: null,
          fill: null,
          error: null,
          createdAt: at,
          updatedAt: at,
        });
      }
    }
    await update((list) => {
      list.push(...made);
    });
    judgeLast(req.chain, req.token);
    return made.map((o) => publicOrder(mirror.get(o.id) ?? o));
  }

  async function cancel(id) {
    need();
    const ok = await move(id, (x) => x.status === "active" || x.status === "triggered", (x) => {
      x.status = "cancelled";
      x.error = null;
    });
    if (ok) return publicOrder(mirror.get(id));
    const o = mirror.get(id);
    if (!o) throw new OrderError("not_found", "Order not found", 404);
    if (o.status === "sending") throw new OrderError("already_sent", "Already sent: it can no longer be cancelled", 409);
    throw new OrderError("final", "This order is over", 409);
  }

  /**
   * Arm again an order that failed, was cancelled or ended unknown. An
   * unknown one may have landed: the browser must say it checked
   * (`confirmUnknown`), or it would trade twice.
   */
  async function rearm(id, { confirmUnknown = false } = {}) {
    need();
    const o = mirror.get(id);
    if (!o) throw new OrderError("not_found", "Order not found", 404);
    if (o.status === "unknown" && !confirmUnknown) {
      throw new OrderError("check_first", "It may have landed: check the explorer, then confirm", 409);
    }
    const ok = await move(id, (x) => ["failed", "cancelled", "unknown"].includes(x.status), (x) => {
      x.status = "active";
      x.attempts = 0;
      x.failures = 0;
      x.retryAfter = 0;
      x.run = null;
      x.hit = null;
      x.tx = null;
      x.fill = null;
      x.error = null;
    });
    if (!ok) throw new OrderError("not_final", "Only a failed, cancelled or unknown order can be armed again", 409);
    judgeLast(o.chain, o.token);
    return publicOrder(mirror.get(id));
  }

  async function remove(id) {
    need();
    const ok = await update((list) => {
      const i = list.findIndex((x) => x.id === id && FINAL.includes(x.status));
      if (i < 0) return false;
      list.splice(i, 1);
      return true;
    });
    if (!ok) throw new OrderError("not_final", "Cancel it first: only an order that is over can be removed", 409);
  }

  return {
    resume,
    lock,
    list,
    create,
    cancel,
    rearm,
    remove,
    status: () => ({ running, feed: feed.state, watching: watching.size }),
    on: (event, fn) => {
      events.on(event, fn);
      return () => events.off(event, fn);
    },
    /** For tests: the runs in progress. */
    get busy() {
      return claimed.size + settling.size;
    },
  };
}
