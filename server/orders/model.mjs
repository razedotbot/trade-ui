/**
 * Orders, the pure part: what an order is, when it fires and how much a sell
 * spends. No I/O here; server/orders/engine.mjs runs them.
 *
 * Kinds, and the move that fires each (the API's live USD price or market
 * cap of the token, `trigger.metric`):
 *
 *   limit_buy    at or below `trigger.value`: spend `amountRaw` of the chain's coin
 *   limit_sell   at or above: sell `share` % of the position
 *   take_profit  at or above: sell `share` % of the position
 *   stop_loss    at or below: sell `share` % of the position
 *
 * Sells placed together for a wallet form a group (take-profit levels and a
 * stop-loss): `share` is a share of the position the group started with. A
 * level sells share / (100 − what the group already sold) of the balance at
 * that moment, so 50 % + 50 % sells half, then the rest, and a 100 % stop
 * after a 25 % take-profit sells what is left. Once a group has sold
 * everything, its other orders are cancelled.
 *
 * Statuses:
 *
 *   active     armed, waiting for the trigger
 *   triggered  claimed by a trigger: quoting and building (nothing signed yet)
 *   sending    signed, its signature or hashes saved, sent or about to be
 *   filled     confirmed on chain                                   (final)
 *   failed     did not fill and will not try again                  (final)
 *   cancelled  by the user, or its group closed the position        (final)
 *   unknown    sent, but whether it landed could not be told        (final)
 *
 * An order fires only by moving from active to triggered in one vault write
 * that checks it is still active; from triggered it signs only by moving to
 * sending in another such write. A status that is not active never fires.
 *
 * Rules the engine keeps (review of 0.4.0):
 *
 *   - A sent order arms again only on proof it did not land: on Solana a
 *     preflight refusal, a failure on chain, or a blockhash expired by
 *     EXPIRY_MARGIN_BLOCKS (solana.mjs) on an RPC that has seen it; on EVM a
 *     known pool rejection, a revert, or its nonce taken by another
 *     transaction. Anything else is settled on chain, never re-sent.
 *   - EVM: every swap of an order is pinned to one nonce (`pin`) from the
 *     moment it is saved, and a retry signs on that nonce or not at all, so
 *     at most one can land. Whether one landed, or the nonce went to
 *     another transaction, is decided by one rule, `nonceVerdict` below.
 *   - The router's price must be on the right side of the trigger
 *     (`fillPriceOk`): a stale or outlier tick never trades at market.
 *   - MAX_ATTEMPTS counts tries that signed; a try that signed nothing
 *     (router or RPC down) arms again with a growing pause, for as long as
 *     the trigger holds.
 *   - A level of a group never fires while another of its levels is
 *     triggered or sending; a group closes when its wallet holds none.
 */

export const KINDS = Object.freeze(["limit_buy", "limit_sell", "take_profit", "stop_loss"]);
export const METRICS = Object.freeze(["price", "mcap"]);
export const FINAL = Object.freeze(["filled", "failed", "cancelled", "unknown"]);
/** Signed tries per arming before an order gives up (a send refused, failed or expired). */
export const MAX_ATTEMPTS = 3;
/** Longest pause between tries that signed nothing (router or RPC down). */
export const MAX_BACKOFF_MS = 30_000;
/**
 * The chains' coins, as the API prices them (its wrapped token) and as the
 * routers count them (`decimals`). From GET /chains, 2026-12-13.
 */
export const NATIVE_COINS = Object.freeze({
  sol: { wrapped: "So11111111111111111111111111111111111111112", decimals: 9 },
  eth: { wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", decimals: 18 },
  bsc: { wrapped: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", decimals: 18 },
  base: { wrapped: "0x4200000000000000000000000000000000000006", decimals: 18 },
  robinhood: { wrapped: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", decimals: 18 },
  arc: { wrapped: "0x3600000000000000000000000000000000000000", decimals: 18 },
  xlayer: { wrapped: "0xe538905cf8410324e03a5a23c1c177a474d59b2b", decimals: 18 },
  monad: { wrapped: "0x3bd359c1119da7da1d913d1c4d2b7c461115433a", decimals: 18 },
  elysium: { wrapped: "0xba876237b0f021a6c6d852d6c26e107997cc5e81", decimals: 18 },
});
export const MAX_LEGS = 10;
export const MAX_ORDER_WALLETS = 25;
/** A priority fee set by hand, at most (lamports; as on the manual swap). */
const PRIORITY_FEE_MAX_LAMPORTS = 100_000_000;

const SOL_MINT = "So11111111111111111111111111111111111111112";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export class OrderError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const isBuy = (kind) => kind === "limit_buy";
/** Which way the metric must move: down to the value, or up to it. */
export const direction = (kind) => (kind === "limit_buy" || kind === "stop_loss" ? "lte" : "gte");

/** The tick's value of the order's metric, or null. */
export function metricOf(trigger, tick) {
  const v = trigger.metric === "mcap" ? tick.marketCapUsd : tick.priceUsd;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** Whether `tick` fires `order` (its status aside). */
export function triggers(order, tick) {
  const v = metricOf(order.trigger, tick);
  if (v == null) return false;
  return direction(order.kind) === "lte" ? v <= order.trigger.value : v >= order.trigger.value;
}

/**
 * How much of `balance` (raw) a sell of `share` % sells when its group has
 * already sold `soldBefore` %: the whole balance once that reaches it all.
 * @returns {{ amount: bigint, pct: number }}
 */
export function sellAmount(balance, share, soldBefore = 0) {
  if (balance <= 0n) return { amount: 0n, pct: 0 };
  // In hundredths of a percent, exact: shares carry two decimals.
  const s = BigInt(Math.round(share * 100));
  const left = 10_000n - BigInt(Math.round(Math.min(100, Math.max(0, soldBefore)) * 100));
  if (left <= s) return { amount: balance, pct: 100 };
  return { amount: (balance * s) / left, pct: (Number(s) / Number(left)) * 100 };
}

/** What the group of `order` has sold already, % of its position. */
export function groupSold(orders, order) {
  if (!order.groupId) return 0;
  let sold = 0;
  for (const o of orders) {
    if (o.id !== order.id && o.groupId === order.groupId && o.status === "filled" && !isBuy(o.kind)) sold += o.share ?? 0;
  }
  return Math.min(100, sold);
}

/** The pause before the next try after `failures` tries that signed nothing. */
export function backoffMs(baseMs, failures) {
  return Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.max(0, Math.min(failures - 1, 10)));
}

/** Another level of `order`'s group is being sent (or about to be). */
export function siblingInFlight(orders, order) {
  if (!order.groupId) return false;
  return orders.some((o) => o.id !== order.id && o.groupId === order.groupId && (o.status === "triggered" || o.status === "sending"));
}

/**
 * Whether the router's quote trades on the right side of the order's
 * trigger. The quote's price per token, in USD:
 *
 *   (coin amount / 10^coinDecimals) × coinUsd / (token amount / 10^tokenDecimals)
 *
 * against the trigger in price (a market-cap trigger turned into a price by
 * the firing tick's own ratio). Buys and stop-losses must trade at or below
 * the trigger, sells and take-profits at or above, each with the order's
 * slippage as slack. → `{ ok, priceUsd, limitUsd }`; ok is false when
 * something is missing (no price, no decimals): then nothing trades.
 */
export function fillPriceOk(order, quote, { coinUsd, coinDecimals, tokenDecimals, hit }) {
  const n = (v) => (typeof v === "string" && /^[0-9]{1,40}$/.test(v) ? Number(v) : NaN);
  const buy = isBuy(order.kind);
  const coinRaw = n(buy ? quote.inAmount : quote.outAmount);
  const tokenRaw = n(buy ? quote.outAmount : quote.inAmount);
  const good = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
  if (!good(coinRaw) || !good(tokenRaw) || !good(coinUsd) || !Number.isInteger(coinDecimals) || !Number.isInteger(tokenDecimals)) {
    return { ok: false, priceUsd: null, limitUsd: null };
  }
  const priceUsd = ((coinRaw / 10 ** coinDecimals) * coinUsd) / (tokenRaw / 10 ** tokenDecimals);
  let limitUsd = order.trigger.value;
  if (order.trigger.metric === "mcap") {
    if (!good(hit?.priceUsd) || !good(hit?.marketCapUsd)) return { ok: false, priceUsd, limitUsd: null };
    limitUsd = order.trigger.value * (hit.priceUsd / hit.marketCapUsd);
  }
  const slip = order.slippageBps / 10_000;
  const ok = direction(order.kind) === "lte" ? priceUsd <= limitUsd * (1 + slip) : priceUsd >= limitUsd * (1 - slip);
  return { ok, priceUsd, limitUsd };
}

/**
 * EVM: blocks on top of the block that holds another transaction on an
 * order's nonce before the order counts as beaten by it (a reorg shallower
 * than this could still put one of its swaps there instead).
 */
export const NONCE_CONFIRM_BLOCKS = 5;

/**
 * An order's EVM pin, `{ nonce, sends: [{ hash, tx }], fee, freeAt }`: the
 * swap's own nonce, every swap the order ever signed on it (older pins,
 * from 0.4.1 and 0.4.2, are read into this shape), and the latest block
 * at which the nonce was seen still free (a start for the search of the
 * block that used it). Null when there is none.
 */
export function pinOf(o) {
  const p = o?.pin;
  if (p && Array.isArray(p.sends)) return p;
  if (p && p.prevHash) {
    return {
      nonce: String(p.prevNonce ?? p.nonce),
      sends: [{ hash: p.prevHash, tx: p.prevTx ?? null }, ...(p.earlier ?? [])],
      fee: p.fee ?? null,
      freeAt: null,
    };
  }
  // A send saved before pins were kept: its swap's nonce, if it is known.
  if (o?.chain !== "sol" && o?.tx?.id && o.tx.nonce != null && !o.tx.approvalsOnly) {
    const nonce = (BigInt(o.tx.nonce) + BigInt(o.tx.approvals?.length ?? 0)).toString();
    return { nonce, sends: [{ hash: o.tx.id, tx: o.tx }], fee: o.tx.fee ?? null, freeAt: null };
  }
  return null;
}

/**
 * THE rule for an EVM order's nonce: has one of its swaps landed, can one
 * still land, or did another transaction take the nonce. Every place that
 * decides it (a send error, settling a send, a retry, an order armed again
 * by hand, a restart) reads the chain with evm.nonceSnapshot and asks this.
 *
 * `snap`: one read of the node's block number, the wallet's mined nonce
 * count, then the receipt and pool state of every swap in the pin
 * (`{ block, mined, sends: [{ hash, state, block }] }`, state confirmed |
 * reverted | pending | gone). Reading the count before the receipts means
 * a swap mined in between shows as mined, never as a used nonce with no
 * receipt.
 *
 * `proof` (evm.nonceProof): the transaction that used the nonce, read from
 * the block where the wallet's nonce count passes it, `{ block, hash,
 * status }` (status: its receipt's, for one of the order's swaps). Empty
 * receipts are never proof that another transaction took the nonce: only
 * that block is.
 *
 * → `{ verdict }`:
 *   - landed (`send`, `block`): one of its swaps is mined: the order filled.
 *   - reverted (`send`): one of its swaps is mined and reverted, and the
 *     node is NONCE_CONFIRM_BLOCKS past its block: it used the nonce, so
 *     none can land; proven unfilled. Less deep: wait (a reorg could drop
 *     it and land another swap of the pin there).
 *   - pending / open: the nonce is still free; one of its swaps is in the
 *     pool (pending) or none is known (open). A retry replaces it on the same
 *     nonce, with a higher fee.
 *   - prove: the nonce is used and no swap of it shows a receipt: the
 *     caller reads the block that used it (evm.nonceProof) and asks again.
 *   - taken: that block holds another transaction on the nonce, and the
 *     node is NONCE_CONFIRM_BLOCKS past it. Only this proves no swap of it
 *     can land. `own`: the order's approval sent alone on the pinned nonce
 *     (approvals-only), whose receipt names that block directly.
 *   - wait: anything less certain (a swap not looked up, the receipt of the
 *     swap the block holds not readable yet, the other transaction not deep
 *     enough). The caller reads again later; if it must stop, the order is
 *     `unknown` and keeps its pin. Never armed without it.
 */
export function nonceVerdict(pin, snap, proof = null, confirmBlocks = NONCE_CONFIRM_BLOCKS, own = []) {
  const nonce = BigInt(pin.nonce);
  const states = new Map((snap?.sends ?? []).map((s) => [s.hash, s]));
  for (const s of pin.sends) {
    const st = states.get(s.hash);
    if (st?.state === "confirmed") return { verdict: "landed", send: s, block: st.block ?? null };
  }
  for (const s of pin.sends) {
    // A reverted receipt with fewer than confirmBlocks on top of it: a reorg
    // could still drop it and land another swap of the pin on that nonce.
    const st = states.get(s.hash);
    if (st?.state !== "reverted") continue;
    if (deep(snap, st.block, confirmBlocks)) return { verdict: "reverted", send: s };
    return { verdict: "wait", why: `one of its swaps reverted in block ${st.block ?? "?"}: waiting ${confirmBlocks} blocks on top of it` };
  }
  if (pin.sends.some((s) => !states.has(s.hash)) || snap?.mined == null) return { verdict: "wait" };
  if (BigInt(snap.mined) <= nonce) {
    return { verdict: pin.sends.some((s) => states.get(s.hash).state === "pending") ? "pending" : "open" };
  }
  // The order's own approval, sent alone on the pinned nonce: its receipt
  // shows the block that used the nonce, no search needed; taken by it once
  // that deep.
  for (const h of own) {
    const st = states.get(h);
    if (st?.state !== "confirmed" && st?.state !== "reverted") continue;
    if (deep(snap, st.block, confirmBlocks)) return { verdict: "taken", by: h, block: st.block };
    return { verdict: "wait", why: `its own approval used its nonce in block ${st.block ?? "?"}: waiting ${confirmBlocks} blocks on top of it` };
  }
  if (!proof || !Number.isInteger(proof.block) || typeof proof.hash !== "string") return { verdict: "prove" };
  const ours = pin.sends.find((s) => s.hash.toLowerCase() === proof.hash.toLowerCase());
  if (ours) {
    if (proof.status === "0x1") return { verdict: "landed", send: ours, block: proof.block };
    if (proof.status === "0x0") {
      if (deep(snap, proof.block, confirmBlocks)) return { verdict: "reverted", send: ours };
      return { verdict: "wait", why: `one of its swaps reverted in block ${proof.block}: waiting ${confirmBlocks} blocks on top of it` };
    }
    return { verdict: "wait", why: "one of its swaps used its nonce, and its receipt is not readable yet" };
  }
  if (deep(snap, proof.block, confirmBlocks)) return { verdict: "taken", by: proof.hash, block: proof.block };
  return { verdict: "wait", why: `another transaction used its nonce in block ${proof.block}: waiting ${confirmBlocks} blocks on top of it` };
}

/** The node is `blocks` past `block` (both known). */
function deep(snap, block, blocks) {
  return Number.isInteger(block) && Number.isInteger(snap?.block) && snap.block >= block + blocks;
}

/** The swap of an order: what it pays with and what it receives. */
export function swapSides(order) {
  const coin = order.chain === "sol" ? SOL_MINT : EVM_NATIVE;
  return isBuy(order.kind) ? { input: coin, output: order.token } : { input: order.token, output: coin };
}

function cleanText(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return s || null;
}

/**
 * A request to place orders → the legs to create, checked. Throws an
 * OrderError (400) on anything off.
 *
 *   { chain, token, symbol?, walletIds: [...], slippageBps, priorityFeeLamports?,
 *     legs: [{ kind, metric, value, amountRaw? (buys), share? (sells) }] }
 *
 * @param {any} body
 * @param {{ chains: string[], wallets: { id: string, family: string }[], maxSlippageBps: number }} ctx
 */
export function checkOrderRequest(body, { chains, wallets, maxSlippageBps }) {
  const bad = (m) => new OrderError("bad_request", m);
  const chain = String(body?.chain ?? "");
  if (!chains.includes(chain)) throw bad("Unknown chain");
  const sol = chain === "sol";
  let token = String(body.token ?? "").trim();
  if (sol ? !MINT_RE.test(token) : !EVM_RE.test(token)) throw bad("Not a token address of this chain");
  if (!sol) token = token.toLowerCase();
  if (token === SOL_MINT || token === EVM_NATIVE) throw bad("Pick a token, not the chain's coin");

  const ids = Array.isArray(body.walletIds) ? body.walletIds : [];
  if (!ids.length) throw bad("Pick the wallets that trade");
  if (ids.length > MAX_ORDER_WALLETS) throw bad(`At most ${MAX_ORDER_WALLETS} wallets per order`);
  if (new Set(ids).size !== ids.length) throw bad("A wallet appears twice");
  const family = sol ? "sol" : "evm";
  for (const id of ids) {
    const w = wallets.find((x) => x.id === id);
    if (!w) throw bad("Unknown wallet");
    if (w.family !== family) throw bad(sol ? "That is not a Solana wallet" : "That is not an EVM wallet");
  }

  const slip = body.slippageBps;
  const cap = Math.min(maxSlippageBps, 10_000);
  if (!Number.isInteger(slip) || slip < 1 || slip > 10_000) throw bad("Set the slippage");
  if (slip > cap) throw new OrderError("slippage_cap", `Slippage above ${cap / 100}% is off on this Trade UI (SWAP_MAX_SLIPPAGE_BPS)`);
  let priorityFeeLamports = null;
  if (sol && body.priorityFeeLamports != null) {
    const f = body.priorityFeeLamports;
    if (!Number.isInteger(f) || f < 0 || f > PRIORITY_FEE_MAX_LAMPORTS) throw bad("Priority fee out of range");
    priorityFeeLamports = f;
  }

  const legs = Array.isArray(body.legs) ? body.legs : [];
  if (!legs.length) throw bad("Add an order");
  if (legs.length > MAX_LEGS) throw bad(`At most ${MAX_LEGS} levels at once`);
  const out = [];
  for (const leg of legs) {
    const kind = String(leg?.kind ?? "");
    if (!KINDS.includes(kind)) throw bad("Unknown order kind");
    const metric = String(leg.metric ?? "");
    if (!METRICS.includes(metric)) throw bad("Trigger on price or market cap");
    const value = leg.value;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1e15) throw bad("Enter the trigger value");
    const o = { kind, trigger: { metric, value } };
    if (isBuy(kind)) {
      const raw = String(leg.amountRaw ?? "");
      if (!/^[1-9][0-9]{0,35}$/.test(raw)) throw bad("Enter how much to spend");
      o.amountRaw = raw;
    } else {
      const share = leg.share;
      if (typeof share !== "number" || !Number.isFinite(share) || share <= 0 || share > 100) throw bad("Sell between 0 and 100% of the position");
      o.share = Math.round(share * 100) / 100;
      if (o.share <= 0) throw bad("Sell between 0 and 100% of the position");
    }
    out.push(o);
  }
  const buys = out.filter((o) => isBuy(o.kind)).length;
  if (buys && buys !== out.length) throw bad("Place buys and sells separately");
  return { chain, token, symbol: cleanText(body.symbol, 24), walletIds: ids, slippageBps: slip, priorityFeeLamports, legs: out };
}

/** What the browser sees of an order: all of it (no secret is ever in one). */
export function publicOrder(o) {
  return structuredClone(o);
}
