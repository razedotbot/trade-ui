/**
 * Solana, server side: the swap a vault wallet signs, and SOL transfers.
 *
 * The server never signs a transaction it did not just receive from the
 * configured router (or build itself, for a transfer), and only for the
 * wallet the router built it for. There is no endpoint that signs bytes the
 * browser sends.
 *
 *   swap:     the router's quote, kept by the server (server/quotes.mjs) →
 *             router `POST /swap-instructions` for this wallet → check the
 *             signer → sign → `sendTransaction` with preflight → signature.
 *             The browser then confirms on `/api/solana/ws`.
 *   transfer: a legacy System transfer with a small priority fee, built here.
 */
import { getTransactionDecoder, getTransactionEncoder } from "@solana/kit";
import { fromBase58, isSolanaAddress, solanaSign, toBase58 } from "./keys.mjs";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** JSON-RPC: sendTransaction's preflight simulation failed (nothing forwarded). */
const PREFLIGHT_FAILURE = -32002;
/**
 * Blocks past a blockhash's last valid height before an empty status can
 * count as expired. Small, so that the check falls inside the status
 * window (STATUS_WINDOW_SLOTS) even for a fresh blockhash (150 blocks of
 * life): an RPC without history can still give a verdict. A load-balanced
 * RPC is covered by the status read itself, which must come from a node
 * that has reached the slot of the height read.
 */
export const EXPIRY_MARGIN_BLOCKS = 20;
/**
 * Slots after a send for which a node's status cache still answers for a
 * transaction that landed: the cache keeps the last 300 rooted blocks, and
 * roots trail the slot a status read reports by about 32. Counted in slots,
 * which run ahead of blocks, so the window errs short.
 */
export const STATUS_WINDOW_SLOTS = 250;
/** The most slots one getBlocks call may span (the RPC's own limit). */
const HISTORY_RANGE_MAX_SLOTS = 500_000;
/** Priority fee a trader may set by hand, in lamports (0.1 SOL). */
const PRIORITY_FEE_MAX_LAMPORTS = 100_000_000;

export class SolanaError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * The body for the router's `POST /swap-instructions`: this wallet and the
 * router's own quote (kept by the server: the browser only names it), built
 * as quoted — the floor the UI showed is the floor the program enforces. The
 * priority fee is the trader's total when given, else the router's estimate
 * capped at `priorityMaxLamports`. Nothing else goes: fee accounts, tips and
 * recipients never reach the router from here.
 */
export function swapRequestBody(owner, quote, { priorityFeeLamports, priorityMaxLamports }) {
  if (!isSolanaAddress(owner)) throw new SolanaError("bad_request", "Not a Solana wallet", 400);
  const q = quote;
  const bad = () => new SolanaError("bad_request", "Malformed quote", 400);
  if (!q || typeof q !== "object" || Array.isArray(q)) throw bad();
  for (const k of ["inputMint", "outputMint"]) {
    if (typeof q[k] !== "string" || !MINT_RE.test(q[k])) throw bad();
  }
  for (const k of ["inAmount", "outAmount", "otherAmountThreshold"]) {
    if (typeof q[k] !== "string" || !/^[0-9]{1,20}$/.test(q[k])) throw bad();
  }
  if (!Array.isArray(q.routePlan) || q.routePlan.length < 1 || q.routePlan.length > 16) throw bad();
  let prioritizationFeeLamports = { priorityLevelWithMaxLamports: { maxLamports: priorityMaxLamports } };
  const fee = priorityFeeLamports;
  if (fee != null) {
    if (typeof fee !== "number" || !Number.isInteger(fee) || fee < 0 || fee > PRIORITY_FEE_MAX_LAMPORTS) {
      throw new SolanaError("bad_request", "Priority fee out of range", 400);
    }
    prioritizationFeeLamports = fee;
  }
  return {
    userPublicKey: owner,
    quoteResponse: q,
    serialize: true,
    wrapAndUnwrapSol: true,
    prioritizationFeeLamports,
  };
}

/** What a failed build says, from the router's status and body. */
export function describeBuildError(status, j) {
  const body = j && typeof j === "object" ? j : {};
  const nested = body.error && typeof body.error === "object" ? body.error.message : body.error;
  const why = body.reason || (Array.isArray(body.reasons) ? body.reasons.join("; ") : "") || nested || `HTTP ${status}`;
  if (status === 401 || status === 403) return "The router refused the API key: check RAZE_API_KEY";
  if (status === 429) return "Too many requests for this API key: wait a moment";
  if (status === 409) return `The route changed since the quote (${why}): try again`;
  if (status === 503) return `Router not ready (${why}): try again in a moment`;
  if (body.reason === "dark_trader") return "SolFi V2 would charge this wallet extra: exclude it and retry";
  return `Could not build the swap: ${why}`;
}

/**
 * Sign the router's unsigned transaction (v1, SIMD-0385) for `owner`. Refuses
 * a transaction that needs any other signer.
 *
 * @param {string} b64 the unsigned transaction
 * @param {string} owner the wallet's address
 * @param {Uint8Array} secret its 64-byte secret key
 */
export function signFor(b64, owner, secret) {
  let tx;
  try {
    tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  } catch {
    throw new SolanaError("bad_build", "The router answered an unreadable transaction");
  }
  const signers = Object.keys(tx.signatures);
  if (signers.length !== 1 || signers[0] !== owner) {
    throw new SolanaError("bad_build", "The router built this transaction for another wallet");
  }
  if (toBase58(secret.subarray(32)) !== owner) {
    throw new SolanaError("bad_key", "The stored key does not match this wallet", 500);
  }
  const signature = solanaSign(secret, Uint8Array.from(tx.messageBytes));
  const signed = getTransactionEncoder().encode({
    ...tx,
    signatures: { ...tx.signatures, [owner]: signature },
  });
  return { signed: Buffer.from(signed).toString("base64"), signature: toBase58(signature) };
}

// ── legacy transfer ────────────────────────────────────────────────────

const SYSTEM_PROGRAM = new Uint8Array(32);
const COMPUTE_BUDGET_PROGRAM = fromBase58("ComputeBudget111111111111111111111111111111");
/** A transfer uses ~450 CU with the two budget instructions. */
const TRANSFER_CU_LIMIT = 1_000;
const TRANSFER_CU_PRICE_MICROLAMPORTS = 200_000n;
/** Base fee (one signature) plus the priority fee of a transfer. */
export const TRANSFER_FEE_LAMPORTS = 5_000n
  + (BigInt(TRANSFER_CU_LIMIT) * TRANSFER_CU_PRICE_MICROLAMPORTS + 999_999n) / 1_000_000n;

function shortvec(n) {
  const out = [];
  let v = n;
  for (;;) {
    let byte = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(byte);
      return out;
    }
    byte |= 0x80;
    out.push(byte);
  }
}

function u32le(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return [...b];
}

function u64le(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return [...b];
}

/**
 * The legacy message of a SOL transfer: set CU limit, set CU price, transfer.
 * @param {{ from: string, to: string, lamports: bigint, blockhash: string }} t
 */
export function transferMessage({ from, to, lamports, blockhash }) {
  const fromKey = fromBase58(from);
  const toKey = fromBase58(to);
  const hash = fromBase58(blockhash);
  if (!fromKey || fromKey.length !== 32 || !toKey || toKey.length !== 32) {
    throw new SolanaError("bad_request", "Bad address", 400);
  }
  if (!hash || hash.length !== 32) throw new SolanaError("rpc", "The RPC answered a malformed blockhash");
  const keys = [fromKey, toKey, SYSTEM_PROGRAM, COMPUTE_BUDGET_PROGRAM];
  const ix = (programIndex, accounts, data) => [
    programIndex, ...shortvec(accounts.length), ...accounts, ...shortvec(data.length), ...data,
  ];
  const bytes = [
    1, 0, 2, // one signer (the payer), no read-only signers, two read-only programs
    ...shortvec(keys.length), ...keys.flatMap((k) => [...k]),
    ...hash,
    ...shortvec(3),
    ...ix(3, [], [2, ...u32le(TRANSFER_CU_LIMIT)]),
    ...ix(3, [], [3, ...u64le(TRANSFER_CU_PRICE_MICROLAMPORTS)]),
    ...ix(2, [0, 1], [...u32le(2), ...u64le(lamports)]),
  ];
  return Uint8Array.from(bytes);
}

/** A signed legacy transaction around `message`, base64. */
function signedLegacy(message, secret) {
  const sig = solanaSign(secret, message);
  return {
    b64: Buffer.from(Uint8Array.from([...shortvec(1), ...sig, ...message])).toString("base64"),
    signature: toBase58(sig),
  };
}

// ── the network ────────────────────────────────────────────────────────

/**
 * @param {{ routerBase: string, apiKey: string, rpcUrl: string, priorityMaxLamports: number }} config
 * @param {{ fetch?: typeof fetch }} [deps]
 */
export function createSolana(config, deps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const mintDecimalsKept = new Map();

  async function rpc(method, params, timeout = 20_000) {
    let r;
    try {
      r = await doFetch(config.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new SolanaError("rpc", "The Solana RPC is unreachable");
    }
    let j;
    try {
      j = await r.json();
    } catch {
      throw new SolanaError("rpc", `The Solana RPC answered ${r.status}`);
    }
    if (j && j.error) {
      // A refused send carries the simulation's error in `data.err`
      // ("AccountNotFound", {"InstructionError":[3,{"Custom":…}]}): keep it, so
      // the browser can say what went wrong.
      const err = j.error.data?.err;
      const detail = err == null ? "" : ` (${typeof err === "string" ? err : JSON.stringify(err)})`;
      const e = new SolanaError("rpc", `${j.error.message || "RPC error"}${detail}`, 422);
      // What the order engine may take as proof a send never left: the
      // preflight's own refusal (-32002 with the simulation's error). Any
      // other error body (a gateway's timeout, "internal error") says
      // nothing about whether the transaction was forwarded.
      e.rpcCode = Number.isInteger(j.error.code) ? j.error.code : null;
      // Except "AlreadyProcessed": the preflight found these very bytes on
      // chain already (a gateway that retried the send after the first copy
      // landed). That one went: the saved signature settles it.
      const already = err === "AlreadyProcessed" || /already been processed/i.test(String(j.error.message ?? ""));
      e.alreadyProcessed = e.rpcCode === PREFLIGHT_FAILURE && already;
      e.preflightRefused = e.rpcCode === PREFLIGHT_FAILURE && err != null && !already;
      throw e;
    }
    return j?.result;
  }

  /** Send a signed transaction with preflight: a swap that would fail is
   *  refused by the simulation instead of paying a fee on chain. */
  async function send(b64) {
    const sig = await rpc("sendTransaction", [
      b64,
      { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 },
    ]);
    if (typeof sig !== "string") throw new SolanaError("rpc", "The RPC did not return a signature");
    return sig;
  }

  return {
    rpc,
    send,

    /** Build `quote` (the router's own) for `owner` on the router. */
    async build(owner, quote, priorityFeeLamports) {
      const body = swapRequestBody(owner, quote, { priorityFeeLamports, priorityMaxLamports: config.priorityMaxLamports });
      const headers = { "content-type": "application/json" };
      if (config.apiKey) headers["x-api-key"] = config.apiKey;
      let r;
      try {
        r = await doFetch(`${config.routerBase}/swap-instructions?chain=sol`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          // A redirect would carry the key and the body elsewhere.
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new SolanaError("router", "The router is unreachable");
      }
      const text = await r.text();
      let j = null;
      try {
        j = JSON.parse(text);
      } catch {
        /* handled below */
      }
      if (r.status !== 200) {
        throw new SolanaError("router", describeBuildError(r.status, j), r.status === 409 ? 409 : 502);
      }
      if (!j || typeof j.swapTransaction !== "string") {
        throw new SolanaError("router", "The router answered without a transaction");
      }
      return j;
    },

    /**
     * Build → sign → send for one vault wallet. `stillUnlocked` is asked right
     * before signing: the build can take seconds, and a vault locked meanwhile
     * signs nothing. `beforeSend` (the order engine's) is awaited with the
     * signature once the transaction is signed: if it throws, nothing is sent.
     */
    async swap(wallet, { quote, priorityFeeLamports }, { stillUnlocked = () => true, beforeSend } = {}) {
      const build = await this.build(wallet.address, quote, priorityFeeLamports);
      if (!stillUnlocked()) throw new SolanaError("locked", "Locked: enter your password", 401);
      // Before the send: the transaction cannot land in a slot before this one
      // (signatureState: how long an empty status proves anything).
      const sentSlot = await rpc("getSlot", [{ commitment: "confirmed" }]);
      if (!Number.isInteger(sentSlot)) throw new SolanaError("rpc", "The RPC did not return a slot");
      const { signed, signature } = signFor(build.swapTransaction, wallet.address, wallet.secret);
      if (beforeSend) await beforeSend({ signature, lastValidBlockHeight: build.lastValidBlockHeight ?? null, sentSlot });
      const sent = await send(signed);
      return {
        signature: sent || signature,
        lastValidBlockHeight: build.lastValidBlockHeight ?? null,
        inAmount: build.inAmount ?? null,
        outAmount: build.outAmount ?? null,
      };
    },

    /**
     * What `owner` holds of `mint`, raw: the largest of its token accounts
     * (either token program), which is the one a swap spends from.
     */
    async tokenBalance(owner, mint) {
      if (!isSolanaAddress(owner) || !MINT_RE.test(mint)) throw new SolanaError("bad_request", "Bad address", 400);
      const r = await rpc("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      if (!Array.isArray(r?.value)) throw new SolanaError("rpc", "The RPC answered malformed token accounts");
      let best = 0n;
      for (const a of r.value) {
        const amt = a?.account?.data?.parsed?.info?.tokenAmount?.amount;
        if (typeof amt === "string" && /^[0-9]{1,20}$/.test(amt) && BigInt(amt) > best) best = BigInt(amt);
      }
      return best;
    },

    /**
     * Where a sent transaction stands: `confirmed` (ok), `failed` (landed with
     * an error: nothing was swapped), `expired` (not found and its blockhash
     * can no longer land), `pending`, or `unknown` (its blockhash can no
     * longer land, but the node cannot show whether it did: `why`).
     * @param {string} signature
     * @param {number | null} lastValidBlockHeight
     * @param {number | null} [sentSlot] a confirmed slot read right before
     *   the send: it cannot have landed before it
     */
    async signatureState(signature, lastValidBlockHeight, sentSlot = null) {
      const judge = (s) => {
        // Only a confirmed status decides: a processed one can still be dropped.
        if (s.confirmationStatus !== "confirmed" && s.confirmationStatus !== "finalized") return { state: "pending" };
        return s.err == null ? { state: "confirmed", slot: s.slot ?? null } : { state: "failed", err: s.err };
      };
      /** → [the status or null, the slot the answering node had reached]. */
      const look = async () => {
        const r = await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
        const seen = Number.isInteger(r?.context?.slot) ? r.context.slot : null;
        const s = Array.isArray(r?.value) ? r.value[0] : undefined;
        return [s ? judge(s) : null, seen];
      };
      const [first] = await look();
      if (first) return first;
      if (lastValidBlockHeight == null) return { state: "pending" };
      // Height and slot from one answer of one node. A load-balanced RPC can
      // answer the status from a node behind the one that gave the height:
      // expired only well past the last valid height, and only on a status
      // read from a node that has reached that slot.
      const info = await rpc("getEpochInfo", [{ commitment: "confirmed" }]);
      const height = info?.blockHeight;
      const slot = info?.absoluteSlot;
      if (!Number.isInteger(height) || !Number.isInteger(slot)) return { state: "pending" };
      if (height <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) return { state: "pending" };
      const [last, seen] = await look();
      if (last) return last;
      if (seen == null || seen < slot) return { state: "pending" };
      // An empty status proves it never landed only while the node's status
      // cache still covers every slot it could have landed in...
      const sent = Number.isInteger(sentSlot) && sentSlot >= 0 ? sentSlot : null;
      if (sent != null && seen <= sent + STATUS_WINDOW_SLOTS) return { state: "expired" };
      // ...or once the node shows it keeps the history of those slots.
      if (sent == null) return { state: "unknown", why: "the slot it was sent at is not known, so an empty status from the RPC proves nothing" };
      try {
        return await this.historyProof(signature, { sentSlot: sent, lastValidBlockHeight, slot, height }, judge);
      } catch (e) {
        return { state: "unknown", why: `the RPC did not show it keeps the transaction history of that slot (${e instanceof Error ? e.message : String(e)})` };
      }
    },

    /**
     * Past the status cache: does this RPC keep the transaction history of
     * every slot where the send could have landed? From `sentSlot` (a
     * confirmed slot read right before the send, so a block of it exists)
     * to the block at `lastValidBlockHeight`, at most `slot - (height -
     * lastValidBlockHeight)` (a block takes at least one slot): its ledger
     * must reach back to `sentSlot`, list a block at `sentSlot`, and list
     * them all (block heights from the first to the last are consecutive:
     * a node resynced from a newer snapshot has a hole), up to that height.
     * Then one status call, so one node answers all three, must find a
     * transaction of the first block and one of the last, and not
     * `signature`. → expired, the status found, or throws.
     */
    async historyProof(signature, { sentSlot, lastValidBlockHeight, slot, height }, judge) {
      const low = await rpc("minimumLedgerSlot", []);
      if (!Number.isInteger(low) || low > sentSlot) throw new SolanaError("rpc", `its ledger starts after slot ${sentSlot}`);
      const end = slot - (height - lastValidBlockHeight);
      if (end < sentSlot) throw new SolanaError("rpc", `its last valid block comes before slot ${sentSlot}`);
      if (end - sentSlot > HISTORY_RANGE_MAX_SLOTS) throw new SolanaError("rpc", `slots ${sentSlot} to ${end} are too many to check`);
      const blocks = await rpc("getBlocks", [sentSlot, end, { commitment: "confirmed" }]);
      if (!Array.isArray(blocks) || blocks[0] !== sentSlot || !blocks.every(Number.isInteger)) {
        throw new SolanaError("rpc", `it does not list the block of slot ${sentSlot}`);
      }
      const lastSlot = blocks[blocks.length - 1];
      const opts = { commitment: "confirmed", encoding: "json", transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 0 };
      const first = await rpc("getBlock", [sentSlot, opts]);
      const last = lastSlot === sentSlot ? first : await rpc("getBlock", [lastSlot, opts]);
      const h0 = first?.blockHeight;
      const h1 = last?.blockHeight;
      if (!Number.isInteger(h0) || !Number.isInteger(h1)) throw new SolanaError("rpc", "it does not give the blocks' heights");
      if (h1 - h0 !== blocks.length - 1) throw new SolanaError("rpc", `its ledger has a gap between slots ${sentSlot} and ${lastSlot}`);
      if (h1 < lastValidBlockHeight) throw new SolanaError("rpc", `its ledger stops before block height ${lastValidBlockHeight}`);
      const probe = (b) => (Array.isArray(b?.signatures) ? b.signatures.find((x) => typeof x === "string" && x !== signature) : null);
      const probes = [probe(first), probe(last)];
      if (!probes[0] || !probes[1]) throw new SolanaError("rpc", `slot ${probes[0] ? lastSlot : sentSlot} has no transaction to probe with`);
      const r = await rpc("getSignatureStatuses", [[signature, ...probes], { searchTransactionHistory: true }]);
      const [mine, ...known] = Array.isArray(r?.value) ? r.value : [];
      if (mine) return judge(mine);
      if (known.length !== 2 || !known.every(Boolean)) throw new SolanaError("rpc", `it does not find a transaction of slots ${sentSlot} and ${lastSlot}`);
      return { state: "expired" };
    },

    /** A mint's decimals, from the chain (kept: they never change). */
    async mintDecimals(mint) {
      if (!MINT_RE.test(mint)) throw new SolanaError("bad_request", "Bad mint", 400);
      if (mintDecimalsKept.has(mint)) return mintDecimalsKept.get(mint);
      const r = await rpc("getTokenSupply", [mint, { commitment: "confirmed" }]);
      const d = r?.value?.decimals;
      if (!Number.isInteger(d) || d < 0 || d > 30) throw new SolanaError("rpc", "The RPC answered odd decimals");
      mintDecimalsKept.set(mint, d);
      return d;
    },

    async balance(address) {
      const r = await rpc("getBalance", [address, { commitment: "confirmed" }]);
      const v = r?.value;
      if (!Number.isInteger(v)) throw new SolanaError("rpc", "The RPC answered a malformed balance");
      return BigInt(v);
    },

    /**
     * Send SOL from a vault wallet. `amount` is lamports as a decimal string,
     * or "max": everything minus the fee.
     */
    async transfer(wallet, to, amount, { stillUnlocked = () => true } = {}) {
      if (!isSolanaAddress(to)) throw new SolanaError("bad_request", "Not a Solana address", 400);
      if (to === wallet.address) throw new SolanaError("bad_request", "That is this wallet's own address", 400);
      let lamports;
      if (amount === "max") {
        lamports = (await this.balance(wallet.address)) - TRANSFER_FEE_LAMPORTS;
        if (lamports <= 0n) throw new SolanaError("bad_request", "Not enough SOL to cover the fee", 400);
      } else {
        if (typeof amount !== "string" || !/^[1-9][0-9]{0,19}$/.test(amount)) {
          throw new SolanaError("bad_request", "Enter an amount", 400);
        }
        lamports = BigInt(amount);
        if (lamports > (1n << 64n) - 1n) throw new SolanaError("bad_request", "Amount too large", 400);
      }
      const latest = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
      const blockhash = latest?.value?.blockhash;
      if (typeof blockhash !== "string") throw new SolanaError("rpc", "The RPC answered no blockhash");
      const message = transferMessage({ from: wallet.address, to, lamports, blockhash });
      if (!stillUnlocked()) throw new SolanaError("locked", "Locked: enter your password", 401);
      const { b64, signature } = signedLegacy(message, wallet.secret);
      const sent = await send(b64);
      return { signature: sent || signature, lamports: lamports.toString() };
    },
  };
}
