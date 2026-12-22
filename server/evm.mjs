/**
 * EVM, server side: swaps of a vault wallet on the Raze EVM router
 * (router.raze.bot, `?chain=` on every call), on Ethereum, BNB Chain, Base, Robinhood Chain, Arc,
 * X Layer, Monad and Elysium.
 *
 * The EVM router speaks the Solana router's API (Jupiter's shape):
 *
 *   quote:   `GET /api/evm/quote` → router `GET /quote`; the answer is kept
 *            here a minute under a random token, like the Solana quotes
 *            (server/quotes.mjs), and the browser trades by naming the token.
 *   swap:    the kept quote → router `POST /swap` with it as `quoteResponse`
 *            for this wallet → every transaction checked (this wallet, this
 *            chain, the quote's token, amounts and floor, the venue's router,
 *            a simulation that passed) → `setupTransactions` and
 *            `swapTransaction` signed as EIP-1559 transactions →
 *            `eth_sendRawTransaction` in nonce order → the swap's hash.
 *   confirm: the swap's receipt, read on each new block the chain's WebSocket
 *            announces (`newHeads`); a read every 2 s only when no socket opens.
 *   balance: a wallet's native or ERC-20 balance and the token's decimals.
 *
 * The server signs only what the router just built for that wallet and that
 * passes the checks above. There is no endpoint that signs browser bytes.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { isEvmAddress } from "./keys.mjs";
import { QuoteBook } from "./quotes.mjs";

const U256_MAX = (1n << 256n) - 1n;
/** The router's own slippage ceiling (0–10000 bps, as on Solana). */
const ROUTER_MAX_SLIPPAGE_BPS = 10_000;
/** How the router writes the native coin (ETH, BNB, OKB…) as a token. */
export const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** A gas limit no swap of the router comes near; above it, refuse. */
const GAS_CEILING = 5_000_000n;
const APPROVE = "0x095ea7b3";
/** Uniswap's Permit2, at the same address on every EVM chain. */
export const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
/** Permit2's approve(address token, address spender, uint160 amount, uint48 expiration). */
const PERMIT2_APPROVE = "0x87517c45";
/** The longest Permit2 allowance this Trade UI signs: 30 minutes from now (the router's own last about a minute). */
export const PERMIT2_MAX_EXPIRY_S = 30 * 60;
/** The pool refused the transaction itself: it is not in it. */
const POOL_REJECTED = /insufficient funds|underpriced|intrinsic gas too low|exceeds block gas limit|invalid sender/i;
/**
 * The nonce is used already: by another transaction, or by these very bytes
 * (a gateway that retried the POST after the first copy was mined). Not a
 * proof either way until the transaction's own hash is looked up.
 */
const NONCE_TOO_LOW = /nonce too low/i;
/** The pool has these bytes already: they went. */
const ALREADY_KNOWN = /already known|known transaction|already imported/i;

/**
 * The chains of the EVM router and their default free RPCs. HTTP must read a
 * receipt by hash: publicnode's free tier refuses that on BSC and Base
 * ("Archive requests require a personal token", 2026-10-09), so those two
 * default to the chains' own public endpoints, which have no WebSocket; new
 * blocks come from publicnode's WebSocket there. Arc, X Layer and Monad use
 * their chains' public endpoints (X Layer's new blocks from dRPC's free
 * WebSocket); Elysium's public RPC has no WebSocket, so its receipts are
 * polled (`ws: ""`). All read receipts (checked 2026-12-11).
 */
export const EVM_CHAINS = {
  eth: { chainId: 1, native: "ETH", rpc: "https://ethereum-rpc.publicnode.com", ws: "wss://ethereum-rpc.publicnode.com" },
  bsc: { chainId: 56, native: "BNB", rpc: "https://bsc-dataseed.bnbchain.org", ws: "wss://bsc-rpc.publicnode.com" },
  base: { chainId: 8453, native: "ETH", rpc: "https://mainnet.base.org", ws: "wss://base-rpc.publicnode.com" },
  robinhood: { chainId: 4663, native: "ETH", rpc: "https://robinhood-rpc.publicnode.com", ws: "wss://robinhood-rpc.publicnode.com" },
  arc: { chainId: 5042, native: "USDC", rpc: "https://rpc.mainnet.arc.io", ws: "wss://rpc.mainnet.arc.io" },
  xlayer: { chainId: 196, native: "OKB", rpc: "https://rpc.xlayer.tech", ws: "wss://xlayer.drpc.org" },
  monad: { chainId: 143, native: "MON", rpc: "https://rpc.monad.xyz", ws: "wss://rpc.monad.xyz" },
  elysium: { chainId: 99901, native: "HYPE", rpc: "https://rpc.elysium.kinetiq.xyz", ws: "" },
};

/** Receipt reads that fail in a row before the wait gives up and says why. */
const RECEIPT_ERRORS_MAX = 3;
/** How far back nonceProof looks for the block that used a nonce. */
const NONCE_PROOF_MAX_BLOCKS = 65_536;

export class EvmError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const bad = (message) => new EvmError("bad_request", message, 400);
const lower = (s) => String(s).toLowerCase();

// ── encoding ────────────────────────────────────────────────────────────

function hexToBytes(hex) {
  const h = String(hex).replace(/^0x/, "");
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) throw new EvmError("bad_build", "Malformed hex from the router");
  return Uint8Array.from(Buffer.from(h, "hex"));
}

const toHex = (bytes) => `0x${Buffer.from(bytes).toString("hex")}`;

/** Big-endian bytes of `n`, no leading zero (0 → empty). */
function intBytes(n) {
  if (n < 0n) throw new RangeError("negative");
  if (n === 0n) return new Uint8Array(0);
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  return Uint8Array.from(Buffer.from(h, "hex"));
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function rlpLength(len, offset) {
  if (len < 56) return Uint8Array.of(offset + len);
  const l = intBytes(BigInt(len));
  return concat(Uint8Array.of(offset + 55 + l.length), l);
}

/** RLP of a byte string, a bigint (as its minimal bytes) or a list of those. */
export function rlp(item) {
  if (Array.isArray(item)) {
    const body = concat(...item.map(rlp));
    return concat(rlpLength(body.length, 0xc0), body);
  }
  const b = typeof item === "bigint" ? intBytes(item) : item;
  if (b.length === 1 && b[0] < 0x80) return b;
  return concat(rlpLength(b.length, 0x80), b);
}

/**
 * Sign an EIP-1559 (type 2) transaction.
 *
 * @param {{ chainId: bigint, nonce: bigint, maxPriorityFeePerGas: bigint, maxFeePerGas: bigint,
 *           gas: bigint, to: string, value: bigint, data: string }} tx
 * @param {Uint8Array} secret the 32-byte private key
 * @returns {{ raw: string, hash: string }}
 */
export function signEip1559(tx, secret) {
  const fields = [
    tx.chainId, tx.nonce, tx.maxPriorityFeePerGas, tx.maxFeePerGas, tx.gas,
    hexToBytes(tx.to), tx.value, hexToBytes(tx.data), [],
  ];
  const digest = keccak_256(concat(Uint8Array.of(2), rlp(fields)));
  const sig = secp256k1.sign(digest, secret, { prehash: false, format: "recovered" });
  const v = BigInt(sig[0]);
  const r = BigInt(toHex(sig.subarray(1, 33)));
  const s = BigInt(toHex(sig.subarray(33, 65)));
  const raw = concat(Uint8Array.of(2), rlp([...fields, v, r, s]));
  return { raw: toHex(raw), hash: toHex(keccak_256(raw)) };
}

/** The address of a 32-byte secp256k1 key, lowercase. */
export function evmAddressOfKey(secret) {
  const pub = secp256k1.getPublicKey(secret, false).subarray(1);
  return toHex(keccak_256(pub).subarray(-20));
}

// ── what goes to the router ────────────────────────────────────────────

/** `native` or a 0x address, as the router spells it (lower case). */
function token(text, what) {
  if (text === "native" || lower(text) === NATIVE) return NATIVE;
  if (isEvmAddress(text)) return lower(text);
  throw bad(`${what} is \`native\` or a 0x address`);
}

/**
 * The router's `GET /quote` query from the browser's: chain, inputMint,
 * outputMint, amount, slippage, hops; anything else is dropped. Throws a 400.
 */
export function quoteQuery(sp, { maxSlippageBps = 5000 } = {}) {
  const chain = sp.get("chain") || "";
  if (!Object.hasOwn(EVM_CHAINS, chain)) throw bad("Unknown EVM chain");
  const inputMint = token(sp.get("inputMint") || "", "inputMint");
  const outputMint = token(sp.get("outputMint") || "", "outputMint");
  if (inputMint === outputMint) throw bad("Input and output are the same token");
  const amount = sp.get("amount") || "";
  if (!/^[1-9][0-9]{0,77}$/.test(amount) || BigInt(amount) > U256_MAX) throw bad("Bad amount");
  const slip = sp.get("slippageBps") ?? "100";
  if (!/^[0-9]{1,5}$/.test(slip)) throw bad("Bad slippageBps");
  const cap = Math.min(maxSlippageBps, ROUTER_MAX_SLIPPAGE_BPS);
  if (Number(slip) > cap) {
    throw new EvmError("slippage_cap", `Slippage above ${cap / 100}% is off for EVM swaps on this Trade UI`, 400);
  }
  const q = new URLSearchParams({ chain, inputMint, outputMint, amount, slippageBps: String(Number(slip)) });
  const hops = sp.get("maxHops");
  if (hops != null && hops !== "") {
    if (!/^[1-3]$/.test(hops)) throw bad("Bad maxHops");
    q.set("maxHops", hops);
  }
  return q;
}

/**
 * What a refused build or quote says, from the router's status and body: the
 * Solana router's `{error, reason}` (or `reasons` when not ready); the key
 * gate's 401 and 429 carry the API's own body.
 */
export function describeRouterError(status, j) {
  const error = j && typeof j.error === "string" ? j.error : "";
  const reason = j && typeof j.reason === "string" ? j.reason : "";
  const reasons = Array.isArray(j?.reasons) ? j.reasons.filter((r) => typeof r === "string") : [];
  if (status === 401 || status === 403) return "The EVM router refused the API key: check RAZE_API_KEY";
  if (status === 429) return "Too many requests for this API key: wait a moment";
  if (error === "route_expired") return "That quote expired: get a new one";
  if (error === "declined") {
    switch (reason) {
      case "no_route": return "No route for this pair on the EVM router";
      case "quote_stale": return "The price moved below the quote's minimum: try again";
      case "amount_too_small":
      case "zero_amount": return "Amount too small";
      default: return `The EVM router declined (${reason || "no reason"})`;
    }
  }
  if (error === "not_ready") {
    if (reasons.some((r) => r.startsWith("overloaded"))) return "The EVM router is busy: try again in a moment";
    return `The EVM router is not ready (${reasons.join("; ") || "starting"})`;
  }
  if (error === "rpc") return `The EVM router could not read the chain (${reason || "RPC"}): try again`;
  return `EVM router: ${reason || error || `HTTP ${status}`}`;
}

/** Why a build's simulation did not pass, as something the trader can act on. */
function describeSimulation(sim) {
  const reason = sim?.status === "requires_approval" ? "requires_approval" : sim?.reason || sim?.status || "unknown";
  switch (reason) {
    case "insufficient_balance": return "Not enough balance in this wallet for this trade";
    case "partial_fill": return "The pool cannot take the whole amount: trade less";
    case "output_below_minimum": return "Less than the minimum would arrive (a taxed token, or the price moved): raise the slippage";
    case "swap_reverted": return `The swap would fail${sim.revertReason ? ` (${sim.revertReason})` : ""}`;
    case "approval_reverted": return "The token refuses the approval";
    case "requires_approval": return "The router's node cannot simulate this swap: not sent";
    default: return `The swap could not be simulated (${reason}): not sent, try again`;
  }
}

/**
 * The build's transactions, checked before anything is signed: this wallet
 * and chain, the quote's amount and floor, approvals of the quote's input
 * token to the venue's router for at most the amount (or, for a router that
 * takes tokens through Permit2, the token approved to Permit2 and Permit2
 * approving the router, each for at most the amount, the latter expiring
 * within PERMIT2_MAX_EXPIRY_S), the swap to that
 * router (or the wrapped-native contract) with the quote's value, a gas
 * limit, a simulation that passed.
 *
 * @returns {Array<{ to: string, data: string, value: bigint, gas: bigint }>}
 */
export function checkedTransactions(build, { quote, owner, chainId, now = Date.now() }) {
  const refuse = (why) => new EvmError("bad_build", `The EVM router built something this Trade UI does not sign (${why})`);
  if (!build || typeof build !== "object") throw refuse("no body");
  if (build.chainId !== chainId || build.quoteId !== quote.quoteId) throw refuse("another quote or chain");
  // The floor in the swap's calldata is the quote's: this Trade UI never moves it.
  if (build.inAmount !== quote.inAmount || build.otherAmountThreshold !== quote.otherAmountThreshold) {
    throw refuse("other amounts than the quote's");
  }
  if (build.simulation?.status !== "passed") {
    throw new EvmError("simulation", describeSimulation(build.simulation), 422);
  }
  const amountIn = BigInt(quote.inAmount);
  // The swap's `to`: the venue's router, or the wrapped token for a wrap or an unwrap.
  const target = lower(quote.router);
  if (!isEvmAddress(target)) throw refuse("no router in the quote");
  // `spender` is null when nothing needs approving (a native input, a wrap or an unwrap).
  const viaPermit2 = build.spender != null && lower(build.spender) === PERMIT2;
  if (build.spender != null && lower(build.spender) !== target && !viaPermit2) throw refuse("another spender");
  const nativeIn = lower(quote.inputMint) === NATIVE;
  const approvals = Array.isArray(build.setupTransactions) ? build.setupTransactions : [];
  if (nativeIn && approvals.length) throw refuse("an approval for a native input");
  if (approvals.length > 2) throw refuse("too many approvals");

  const one = (tx, what) => {
    if (!tx || typeof tx !== "object") throw refuse(`no ${what}`);
    if (lower(tx.from) !== lower(owner)) throw refuse(`${what} from another wallet`);
    if (tx.chainId !== chainId) throw refuse(`${what} on another chain`);
    if (!isEvmAddress(tx.to) || typeof tx.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(tx.data)) throw refuse(`${what} malformed`);
    if (typeof tx.value !== "string" || !/^[0-9]{1,78}$/.test(tx.value)) throw refuse(`${what} value`);
    if (typeof tx.gas !== "string" || !/^[1-9][0-9]{0,9}$/.test(tx.gas) || BigInt(tx.gas) > GAS_CEILING) throw refuse(`${what} gas`);
    return { to: lower(tx.to), data: lower(tx.data), value: BigInt(tx.value), gas: BigInt(tx.gas) };
  };

  const word = (data, i) => data.slice(10 + 64 * i, 10 + 64 * (i + 1));
  const addressWord = (w) => (w.slice(0, 24) === "0".repeat(24) ? `0x${w.slice(24)}` : null);
  const out = approvals.map((a, i) => {
    const tx = one(a, `approval ${i + 1}`);
    if (tx.value !== 0n) throw refuse("an approval with value");
    if (viaPermit2 && tx.to === PERMIT2) {
      // Permit2 lets the router pull at most the amount of the input token.
      if (tx.data.length !== 2 + 8 + 256 || !tx.data.startsWith(PERMIT2_APPROVE)) throw refuse("not a Permit2 approve call");
      if (addressWord(word(tx.data, 0)) !== lower(quote.inputMint)) throw refuse("a Permit2 approval of another token");
      if (addressWord(word(tx.data, 1)) !== target) throw refuse("a Permit2 approval to another spender");
      if (BigInt(`0x${word(tx.data, 2)}`) > amountIn) throw refuse("an approval above the amount");
      // A short-lived allowance only: one the swap uses at once, not a pull
      // right the router keeps if the swap never happens.
      const expiration = BigInt(`0x${word(tx.data, 3)}`);
      if (expiration > BigInt(Math.floor(now / 1000) + PERMIT2_MAX_EXPIRY_S)) throw refuse("a Permit2 approval that lasts too long");
      return tx;
    }
    if (tx.to !== lower(quote.inputMint)) throw refuse("an approval of another token");
    // approve(address spender, uint256 amount): selector + two words.
    if (tx.data.length !== 2 + 8 + 128 || !tx.data.startsWith(APPROVE)) throw refuse("not an approve call");
    const spender = addressWord(word(tx.data, 0));
    if (spender !== (viaPermit2 ? PERMIT2 : target)) throw refuse("an approval to another spender");
    if (BigInt(`0x${word(tx.data, 1)}`) > amountIn) throw refuse("an approval above the amount");
    return tx;
  });
  // Through Permit2, the router can pull nothing unless Permit2 says so.
  if (viaPermit2 && approvals.length && !out.some((tx) => tx.to === PERMIT2)) throw refuse("a Permit2 route without its approval");
  const swap = one(build.swapTransaction, "swap");
  if (swap.to !== target) throw refuse("a swap to another contract");
  if (swap.value !== (nativeIn ? amountIn : 0n)) throw refuse("a swap with another value");
  out.push(swap);
  return out;
}

// ── the network ────────────────────────────────────────────────────────

/**
 * @param {{ routerEvmBase: string, apiKey: string, maxSlippageBps: number,
 *           evmRpc: Record<string, { http: string, ws: string }> }} config
 * @param {{ fetch?: typeof fetch, WebSocket?: typeof WebSocket | null, book?: QuoteBook,
 *           pollMs?: number }} [deps]
 */
export function createEvm(config, deps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const Socket = "WebSocket" in deps ? deps.WebSocket : globalThis.WebSocket;
  const pollMs = deps.pollMs ?? 2000;
  const book = deps.book ?? new QuoteBook();
  /** The next nonce each address is due, past what the RPC may not see yet. */
  const nextNonce = new Map();
  /** The last hash each address sent (to tell a dropped one from a slow RPC). */
  const lastHash = new Map();
  /** One send at a time per address: the nonces stay in order. */
  const queues = new Map();

  const rpcUrls = (chain) => {
    const r = config.evmRpc[chain];
    if (!r) throw bad("Unknown EVM chain");
    return r;
  };

  async function rpc(chain, method, params, timeout = 15_000) {
    let r;
    try {
      r = await doFetch(rpcUrls(chain).http, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new EvmError("rpc", `The ${chain} RPC is unreachable`);
    }
    let j;
    try {
      j = await r.json();
    } catch {
      throw new EvmError("rpc", `The ${chain} RPC answered ${r.status}`);
    }
    if (j?.error) throw new EvmError("rpc", `${chain} RPC: ${j.error.message || "error"}`, 422);
    return j?.result;
  }

  /**
   * Several calls in one JSON-RPC batch: one request, so (behind a load
   * balancer, as a rule) one node answers them all, in order. → the results.
   */
  async function rpcBatch(chain, calls, timeout = 15_000) {
    let r;
    try {
      r = await doFetch(rpcUrls(chain).http, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(calls.map(([method, params], i) => ({ jsonrpc: "2.0", id: i + 1, method, params }))),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new EvmError("rpc", `The ${chain} RPC is unreachable`);
    }
    let j;
    try {
      j = await r.json();
    } catch {
      throw new EvmError("rpc", `The ${chain} RPC answered ${r.status}`);
    }
    if (!Array.isArray(j)) {
      const e = new EvmError("rpc", `The ${chain} RPC does not answer JSON-RPC batches: set EVM_RPC_URL_${chain.toUpperCase()} to an RPC that answers batches`);
      e.noBatches = true;
      throw e;
    }
    const byId = new Map(j.map((x) => [x?.id, x]));
    return calls.map((_, i) => {
      const x = byId.get(i + 1);
      if (!x || x.error) throw new EvmError("rpc", `${chain} RPC: ${x?.error?.message || "no answer in the batch"}`, 422);
      return x.result;
    });
  }

  /** What checkBatches found per chain: `{ state, message, at }`. */
  const batchChecks = {};

  /**
   * Whether each chain's RPC answers JSON-RPC batches (the order engine
   * reads a pinned nonce with one): run when the server starts, which it
   * also does after the RPC settings are saved. state: checking | ok |
   * no_batches | unreachable.
   */
  async function checkBatches(chains = Object.keys(EVM_CHAINS)) {
    await Promise.all(chains.map(async (chain) => {
      batchChecks[chain] = { state: "checking", message: null, at: Date.now() };
      try {
        await rpcBatch(chain, [["eth_chainId", []], ["eth_blockNumber", []]], 10_000);
        batchChecks[chain] = { state: "ok", message: null, at: Date.now() };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        batchChecks[chain] = { state: e?.noBatches ? "no_batches" : "unreachable", message, at: Date.now() };
      }
    }));
    return { ...batchChecks };
  }

  /** A GET with `query`, or a POST of `body`; the chain is in the URL of both. */
  async function router(path, chain, { query, body } = {}) {
    const search = new URLSearchParams(query);
    search.set("chain", chain);
    const headers = { accept: "application/json" };
    if (body) headers["content-type"] = "application/json";
    if (config.apiKey) headers["x-api-key"] = config.apiKey;
    let r;
    try {
      r = await doFetch(`${config.routerEvmBase}${path}?${search}`, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? JSON.stringify(body) : undefined,
        // A redirect would carry the key and the body elsewhere.
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { status: 0, j: null };
    }
    let j = null;
    try {
      j = JSON.parse(await r.text());
    } catch {
      /* handled by the callers */
    }
    return { status: r.status, j };
  }

  function serial(address, fn) {
    const key = lower(address);
    const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  }

  async function fees(chain, build) {
    const f = build.costs;
    const ok = (v) => typeof v === "string" && /^[0-9]{1,30}$/.test(v);
    if (f && ok(f.maxFeePerGas) && ok(f.maxPriorityFeePerGas)) {
      return { maxFeePerGas: BigInt(f.maxFeePerGas), maxPriorityFeePerGas: BigInt(f.maxPriorityFeePerGas) };
    }
    const [block, tip] = await Promise.all([
      rpc(chain, "eth_getBlockByNumber", ["latest", false]),
      rpc(chain, "eth_maxPriorityFeePerGas", []).catch(() => "0x0"),
    ]);
    const base = BigInt(block?.baseFeePerGas ?? "0x0");
    const prio = BigInt(tip ?? "0x0");
    return { maxFeePerGas: base * 2n + prio, maxPriorityFeePerGas: prio };
  }

  /**
   * Sign `txs` (checked already) as EIP-1559 transactions of `wallet`, with
   * consecutive nonces from the pending count, and send them in order.
   * `stillUnlocked` is asked right before signing.
   *
   * @returns {Promise<string[]>} the hashes, in order
   */
  function signAndSend(chain, wallet, txs, fee, {
    stillUnlocked = () => true, beforeSend, nonce: pinned = null, bumpFrom = null,
    what = (i, n) => (i < n - 1 ? "the approval" : "the swap"),
  } = {}) {
    const chainId = EVM_CHAINS[chain].chainId;
    return serial(wallet.address, async () => {
      const pending = BigInt(await rpc(chain, "eth_getTransactionCount", [wallet.address, "pending"]));
      const key = `${chain}:${lower(wallet.address)}`;
      const known = nextNonce.get(key) ?? 0n;
      let start;
      let approvalsOnly = false;
      if (pinned != null) {
        // The order engine retrying a swap that may still be in the pool: the
        // new swap (the last transaction) takes exactly the pinned nonce, so at
        // most one of them can land; approvals the new build still needs go
        // right before it. If that is no longer possible (the chain mined
        // past it since the engine looked), nothing is signed: the engine
        // looks again (orders/model.mjs nonceVerdict).
        const mined = BigInt(await rpc(chain, "eth_getTransactionCount", [wallet.address, "latest"]));
        const want = BigInt(pinned) - BigInt(txs.length - 1);
        if (want < mined && mined <= BigInt(pinned) && txs.length > 1) {
          // The pinned nonce is still free, but the approvals the new build
          // needs no longer fit before it (an earlier approval was mined and
          // the router asks for one again). Only the approvals go, from the
          // pinned nonce on: they use it up, so no earlier swap can land, and
          // the engine then sends a fresh swap without a pin.
          approvalsOnly = true;
          start = BigInt(pinned);
        } else if (want < mined) {
          throw new EvmError("nonce_moved", "The chain moved past its pinned nonce since it was checked: looking again before any send", 409);
        } else {
          start = want;
        }
      } else {
        start = pending > known ? pending : known;
        if (known > pending) {
          // The RPC counts fewer than this process sent: a lagging node, or a
          // transaction dropped from the pool, which would leave a gap that
          // stalls every later one. Dropped (unknown to the RPC): start again
          // from the pending count.
          const h = lastHash.get(key);
          const seen = h ? await rpc(chain, "eth_getTransactionByHash", [h]).catch(() => undefined) : undefined;
          if (seen === null) start = pending;
        }
      }
      // A replacement must pay more than the transaction it replaces.
      let paid = fee;
      if (bumpFrom) {
        const up = (v) => (BigInt(v) * 125n) / 100n + 1n;
        const max = (a, b) => (a > b ? a : b);
        paid = {
          maxFeePerGas: max(fee.maxFeePerGas, up(bumpFrom.maxFeePerGas)),
          maxPriorityFeePerGas: max(fee.maxPriorityFeePerGas, up(bumpFrom.maxPriorityFeePerGas)),
        };
      }
      let nonce = start;
      if (!stillUnlocked()) throw new EvmError("locked", "Locked: enter your password", 401);
      const signed = (approvalsOnly ? txs.slice(0, -1) : txs).map((tx) => {
        const s = signEip1559({ chainId: BigInt(chainId), nonce, ...paid, ...tx }, wallet.secret);
        nonce += 1n;
        return s;
      });
      // The order engine records the hashes first: if that fails, nothing goes.
      if (beforeSend) {
        await beforeSend({
          hashes: signed.map((s) => s.hash),
          nonce: start.toString(),
          approvalsOnly,
          fee: { maxFeePerGas: paid.maxFeePerGas.toString(), maxPriorityFeePerGas: paid.maxPriorityFeePerGas.toString() },
        });
      }
      const sent = [];
      const keep = (n) => {
        if (n > (nextNonce.get(key) ?? 0n)) nextNonce.set(key, n);
        if (sent.length) lastHash.set(key, sent[sent.length - 1]);
      };
      for (const s of signed) {
        try {
          await rpc(chain, "eth_sendRawTransaction", [s.raw]);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const answered = e instanceof EvmError && e.status === 422;
          // The pool has it already (a retry of the same bytes): it went.
          if (answered && ALREADY_KNOWN.test(msg)) {
            sent.push(s.hash);
            continue;
          }
          // Its nonce is taken: by these bytes (they went), or by another
          // transaction. Look the hash up; unknown, the chain decides later.
          if (answered && NONCE_TOO_LOW.test(msg)) {
            const seen = await rpc(chain, "eth_getTransactionByHash", [s.hash]).catch(() => undefined);
            if (seen) {
              sent.push(s.hash);
              continue;
            }
          }
          if (sent.length) keep(start + BigInt(sent.length));
          const err = new EvmError("rpc", `Could not send ${what(sent.length, txs.length)}: ${msg.replace(/^\w+ RPC: /, "")}`, 422);
          // Proof it did not go: only the pool's own refusals of this
          // transaction. A timeout, an "internal error" from a gateway that
          // may have forwarded it, no answer at all: it may be in the pool.
          err.maybeSent = !(answered && POOL_REJECTED.test(msg));
          err.sentHashes = [...sent];
          throw err;
        }
        sent.push(s.hash);
      }
      keep(nonce);
      if (approvalsOnly) sent.approvalsOnly = true;
      return sent;
    });
  }

  return {
    book,
    rpc,
    signAndSend,
    checkBatches,
    /** The latest checkBatches result per chain. */
    batchChecks: () => ({ ...batchChecks }),

    /** → router `GET /quote`. Resolves `{ status, body }` to send as JSON. */
    async quote(searchParams) {
      const query = quoteQuery(searchParams, { maxSlippageBps: config.maxSlippageBps });
      const chain = query.get("chain");
      const { status, j } = await router("/quote", chain, { query });
      if (status === 0) return { status: 502, body: { error: { code: "upstream_unavailable", message: "The EVM router is unreachable" } } };
      if (status !== 200) {
        // The router's own code (`no_route`, `not_ready`, …), a sentence to show.
        const code = j?.error === "declined" ? j.reason : typeof j?.error === "string" ? j.error : "upstream";
        return { status: status === 401 || status === 403 ? 502 : status, body: { error: { code: code || "upstream", message: describeRouterError(status, j) } } };
      }
      const amount = (v) => typeof v === "string" && /^[0-9]{1,78}$/.test(v);
      if (
        !j || typeof j.quoteId !== "string" || j.chainId !== EVM_CHAINS[chain].chainId
        || !amount(j.inAmount) || !amount(j.outAmount) || !amount(j.otherAmountThreshold)
        || !isEvmAddress(j.router) || !Array.isArray(j.routePlan)
      ) {
        return { status: 502, body: { error: { code: "upstream", message: "The EVM router answered without a quote" } } };
      }
      return { status: 200, body: { ...j, quoteToken: book.put({ evm: true, chain, quote: j }) } };
    },

    /**
     * Build → check → sign → send for one vault wallet. `stillUnlocked` is
     * asked right before signing: a vault locked meanwhile signs nothing.
     * `beforeSend` (the order engine's) is awaited with the signed hashes: if
     * it throws, nothing is sent.
     */
    async swap(wallet, kept, { stillUnlocked = () => true, beforeSend, nonce, bumpFrom } = {}) {
      if (!kept?.evm) throw new EvmError("quote_expired", "That quote expired: get a new one", 409);
      const { chain, quote } = kept;
      const chainId = EVM_CHAINS[chain].chainId;
      if (evmAddressOfKey(wallet.secret) !== lower(wallet.address)) {
        throw new EvmError("bad_key", "The stored key does not match this wallet", 500);
      }
      // The quote back as it came, Jupiter style: the router builds the one it
      // holds. `simulate: true`: since 2026-11-03 the router simulates (and
      // takes the gas limits from the simulation) only when asked, and this
      // Trade UI signs only a build whose simulation passed.
      const { status, j } = await router("/swap", chain, {
        body: { userPublicKey: wallet.address, destinationTokenAccount: wallet.address, quoteResponse: quote, simulate: true },
      });
      if (status === 0) throw new EvmError("router", "The EVM router is unreachable");
      if (status !== 200) throw new EvmError("router", describeRouterError(status, j), status === 409 ? 409 : 502);
      const txs = checkedTransactions(j, { quote, owner: wallet.address, chainId });
      const fee = await fees(chain, j);
      const sent = await signAndSend(chain, wallet, txs, fee, { stillUnlocked, beforeSend, nonce, bumpFrom });
      if (sent.approvalsOnly) return { approvalsOnly: true, approvals: [...sent], chain };
      return {
        signature: sent[sent.length - 1],
        hash: sent[sent.length - 1],
        approvals: sent.slice(0, -1),
        chain,
        inAmount: quote.inAmount,
        outAmount: j.simulation?.outAmount ?? quote.outAmount,
        otherAmountThreshold: quote.otherAmountThreshold,
      };
    },

    /**
     * Wait for `hash`'s receipt: read on every new block the chain's socket
     * announces, and once right after subscribing; a read every `pollMs`
     * only when no socket can be opened.
     */
    confirm(chain, hash, { timeoutMs = 120_000, signal } = {}) {
      if (!Object.hasOwn(EVM_CHAINS, chain)) return Promise.reject(bad("Unknown EVM chain"));
      if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return Promise.reject(bad("Bad transaction hash"));
      return new Promise((resolve, reject) => {
        let done = false;
        let ws = null;
        let poll = null;
        let reading = false;
        /** A block came while a read was in flight: read once more after it. */
        let again = false;
        let errors = 0;
        const finish = (err, value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (poll) clearInterval(poll);
          try { ws?.close(); } catch { /* ignore */ }
          if (err) reject(err);
          else resolve(value);
        };
        const timer = setTimeout(
          () => finish(new EvmError("timeout", "Not confirmed yet: check the explorer", 504)),
          timeoutMs,
        );
        // The browser went away or the vault locked: stop watching.
        signal?.addEventListener("abort", () => finish(new EvmError("gone", "No longer waiting", 499)), { once: true });
        const check = () => {
          if (done) return;
          if (reading) {
            again = true;
            return;
          }
          reading = true;
          rpc(chain, "eth_getTransactionReceipt", [hash])
            .then((rc) => {
              errors = 0;
              if (!rc) return;
              const block = rc.blockNumber ? Number(BigInt(rc.blockNumber)) : null;
              if (rc.status === "0x1") finish(null, { status: "confirmed", block, gasUsed: rc.gasUsed ? BigInt(rc.gasUsed).toString() : null });
              else finish(new EvmError("reverted", "The swap failed on-chain (reverted)", 422));
            })
            .catch((e) => {
              // A slow answer: the next block decides. An RPC that refuses
              // receipt reads would leave the trader waiting for nothing.
              if (++errors >= RECEIPT_ERRORS_MAX) {
                const why = (e instanceof Error ? e.message : String(e)).replace(/^\w+ RPC: /, "");
                finish(new EvmError("rpc", `Sent, but the ${chain} RPC cannot read its receipt (${why}): check the explorer, and set EVM_RPC_URL_${chain.toUpperCase()} to an RPC that can`, 502));
              }
            })
            .finally(() => {
              reading = false;
              if (again && !done) {
                again = false;
                check();
              }
            });
        };
        const fallback = () => {
          if (done || poll) return;
          check();
          poll = setInterval(check, pollMs);
        };
        if (!Socket || !rpcUrls(chain).ws) return fallback();
        try {
          ws = new Socket(rpcUrls(chain).ws);
        } catch {
          return fallback();
        }
        ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] }));
        ws.onmessage = (ev) => {
          let m;
          try {
            m = JSON.parse(String(ev.data));
          } catch {
            return;
          }
          if (m.id === 1) {
            if (m.error) fallback();
            else check(); // it may have landed before the subscription
            return;
          }
          if (m.method === "eth_subscription") check();
        };
        ws.onerror = () => fallback();
        ws.onclose = () => fallback();
      });
    },

    /**
     * What the order engine needs to judge a pinned nonce, in one batch read
     * in this order: the node's block number, `address`'s mined nonce count,
     * then each hash's receipt and pool entry. → `{ batch: true, block,
     * mined, sends: [{ hash, state, block }] }`, state confirmed | reverted |
     * pending (in the pool) | gone (unknown to the node). Consistency only:
     * that another transaction took the nonce is proven by nonceProof.
     */
    async nonceSnapshot(chain, address, hashes) {
      if (!Object.hasOwn(EVM_CHAINS, chain)) throw bad("Unknown EVM chain");
      if (!isEvmAddress(address)) throw bad("Bad address");
      const calls = [
        ["eth_blockNumber", []],
        ["eth_getTransactionCount", [address, "latest"]],
        ...hashes.map((h) => ["eth_getTransactionReceipt", [h]]),
        ...hashes.map((h) => ["eth_getTransactionByHash", [h]]),
      ];
      const out = await rpcBatch(chain, calls);
      const sends = hashes.map((hash, i) => {
        const rc = out[2 + i];
        if (rc) {
          return { hash, state: rc.status === "0x1" ? "confirmed" : "reverted", block: rc.blockNumber ? Number(BigInt(rc.blockNumber)) : null };
        }
        return { hash, state: out[2 + hashes.length + i] ? "pending" : "gone", block: null };
      });
      return { batch: true, block: Number(BigInt(out[0])), mined: BigInt(out[1]).toString(), sends };
    },

    /**
     * The transaction that used `address`'s nonce `nonce`, read from the
     * chain itself: the first block whose nonce count passes it (searched
     * between `lo`, a block where it was still free if known, and `hi`),
     * then that block's own transaction from `address` on that nonce. For
     * one of `hashes` (the order's swaps), its receipt status too.
     * → `{ block, hash, status }` (status "0x1" | "0x0" | null: not ours, or
     * no receipt readable). Anything not read throws: no proof.
     */
    async nonceProof(chain, address, nonce, { lo = null, hi, hashes = [] } = {}) {
      if (!Object.hasOwn(EVM_CHAINS, chain)) throw bad("Unknown EVM chain");
      if (!isEvmAddress(address)) throw bad("Bad address");
      if (!Number.isInteger(hi) || hi < 0) throw bad("Bad block");
      const n = BigInt(nonce);
      const tag = (b) => `0x${b.toString(16)}`;
      const count = async (b) => {
        const v = await rpc(chain, "eth_getTransactionCount", [address, tag(b)]);
        if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v)) throw new EvmError("rpc", `no nonce count at block ${b}`, 502);
        return BigInt(v);
      };
      let top = hi;
      if ((await count(top)) <= n) throw new EvmError("rpc", `the node still counts the nonce free at block ${top}`, 502);
      let low = Number.isInteger(lo) && lo >= 0 && lo < top ? lo : null;
      if (low != null && (await count(low)) > n) {
        top = low;
        low = null;
      }
      for (let step = 64; low == null; step *= 2) {
        if (step > NONCE_PROOF_MAX_BLOCKS) throw new EvmError("rpc", `its nonce was used more than ${NONCE_PROOF_MAX_BLOCKS} blocks back`, 502);
        const b = Math.max(0, top - step);
        if ((await count(b)) <= n) low = b;
        else if (b === 0) throw new EvmError("rpc", "the nonce count is past it from the first block on", 502);
        else top = b;
      }
      // count(low) <= nonce < count(top): the block that used it is in (low, top].
      while (top - low > 1) {
        const mid = Math.floor((low + top) / 2);
        if ((await count(mid)) > n) top = mid;
        else low = mid;
      }
      const block = await rpc(chain, "eth_getBlockByNumber", [tag(top), true]);
      if (!block || !Array.isArray(block.transactions)) throw new EvmError("rpc", `block ${top} could not be read`, 502);
      const tx = block.transactions.find((t) => t && typeof t === "object" && typeof t.from === "string"
        && lower(t.from) === lower(address) && typeof t.nonce === "string" && BigInt(t.nonce) === n);
      if (!tx || typeof tx.hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(tx.hash)) {
        throw new EvmError("rpc", `block ${top} does not show the transaction on that nonce`, 502);
      }
      const hash = lower(tx.hash);
      let status = null;
      if (hashes.some((h) => lower(h) === hash)) {
        const rc = await rpc(chain, "eth_getTransactionReceipt", [hash]);
        if (rc && (rc.status === "0x1" || rc.status === "0x0")) status = rc.status;
      }
      return { block: top, hash, status };
    },

    /**
     * `owner`'s balance of `token` (`native` or a 0x address), raw, and the
     * token's decimals. Without an owner, the decimals only (`raw` null).
     */
    async balance(chain, owner, token) {
      if (!Object.hasOwn(EVM_CHAINS, chain)) throw bad("Unknown EVM chain");
      if (owner && !isEvmAddress(owner)) throw bad("Bad owner");
      if (token === "native") {
        if (!owner) return { raw: null, decimals: 18 };
        const v = await rpc(chain, "eth_getBalance", [owner, "latest"]);
        return { raw: BigInt(v ?? "0x0").toString(), decimals: 18 };
      }
      if (!isEvmAddress(token)) throw bad("Bad token");
      const word = String(owner).toLowerCase().replace(/^0x/, "").padStart(64, "0");
      const [dec, bal] = await Promise.all([
        rpc(chain, "eth_call", [{ to: token, data: "0x313ce567" }, "latest"]),
        owner ? rpc(chain, "eth_call", [{ to: token, data: `0x70a08231${word}` }, "latest"]) : null,
      ]);
      const word256 = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(v);
      if (!word256(dec) || (owner && !word256(bal))) throw new EvmError("rpc", "Not a token on this chain", 422);
      const decimals = Number(BigInt(dec));
      if (!Number.isInteger(decimals) || decimals > 36) throw new EvmError("rpc", "The token reports odd decimals", 422);
      return { raw: owner ? BigInt(bal).toString() : null, decimals };
    },
  };
}
