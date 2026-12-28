/**
 * What a launch can be made of: one table for the Deploy page
 * (src/app/deploy/page.tsx) and the server that fills the router's request
 * and checks its answer (launch.mjs, launchEvm.mjs), so the page never
 * offers what the other side refuses. Read against the launch router's
 * catalogue and API reference on 2026-12-28.
 */

/**
 * A launchpad's own setting: the page draws its control from this and the
 * server holds the value to it (`padOptions`).
 *
 * @typedef {object} PadOption
 * @property {string} id
 * @property {string} label
 * @property {string} [hint]
 * @property {"number" | "choice" | "check" | "text"} kind
 * @property {string | boolean} value the default
 * @property {number} [min]
 * @property {number} [max]
 * @property {Array<{ id: string, label: string }>} [choices]
 */

/** @returns {PadOption} */
const num = (id, label, hint, value, min, max) => ({ id, label, hint, kind: "number", value, min, max });
/** @returns {PadOption} */
const pick = (id, label, value, choices, hint) => ({ id, label, hint, kind: "choice", value, choices: choices.map(([k, l]) => ({ id: k, label: l })) });
/** @returns {PadOption} */
const check = (id, label) => ({ id, label, kind: "check", value: false });
const pct = (...n) => n.map((x) => [String(x), `${x}%`]);

/** Wallets in one launch, the creator included. */
export const MAX_WALLETS = 50;

/**
 * Solana's launchpads.
 *
 * @typedef {object} SolPad
 * @property {string} id
 * @property {string} label
 * @property {string} note
 * @property {string} [router] the id in the router's catalogue where it is another one
 * @property {boolean} [ownMetadata] the metadata URL is required: the router pins none for it
 * @property {string} [slippage] the router's default, in %, where it is not 99
 * @property {PadOption[]} [options]
 */

/** @type {SolPad[]} */
export const SOL_PADS = [
  { id: "pump", label: "Pump.fun", note: "Bonding curve, SOL or USDC" },
  { id: "raydium", label: "LetsBonk", note: "Raydium LaunchLab, SOL" },
  { id: "usd1", label: "USD1", note: "Raydium LaunchLab, USD1", router: "raydium" },
  { id: "meteora", label: "Bags", note: "Meteora DBC, SOL" },
  { id: "surge", label: "Surge", note: "Raydium LaunchLab on Surge's platform, SOL" },
  {
    id: "meteoradamm", label: "Meteora DAMM v2", note: "No curve: 1B tokens go straight into a DAMM v2 pool of their own, against SOL",
    ownMetadata: true, slippage: "1",
    options: [
      num("marketCap", "Opening market cap", "SOL", "30", 0.1, 1_000_000),
      num("fee", "Trading fee", "%", "1", 0.01, 99),
      pick("lock", "Liquidity", "permanent", [["permanent", "Locked for good"], ["none", "Yours to withdraw"]]),
    ],
  },
  {
    id: "meteoradbc", label: "Meteora DBC", note: "A Meteora bonding curve on a config of yours already on chain; amounts are in the config's quote",
    ownMetadata: true, slippage: "1",
    options: [{ id: "config", label: "DBC config", hint: "its address", kind: "text", value: "" }],
  },
];

/** Raydium LaunchLab's modes. */
export const BONK_TYPES = [
  { id: "standard", label: "LetsBonk" },
  { id: "bonkers", label: "Bonkers" },
  { id: "balanced", label: "Balanced" },
  { id: "stonkfun", label: "StonkFun" },
  { id: "stonkfun-reward", label: "StonkFun reward" },
];

/** Where Bags finds a fee claimer: an account of these, or (`solana`) a wallet's address. */
export const FEE_PROVIDERS = ["twitter", "tiktok", "kick", "github", "moltbook", "domain", "solana"];

/**
 * An EVM launchpad as Trade UI launches on it.
 *
 * @typedef {object} EvmPad
 * @property {string} label
 * @property {string} note
 * @property {"bundled" | "after" | "exempt" | "none"} coBuys how the other
 *   wallets buy: `bundled` inside the launch, paid by the deployer, the tokens
 *   to each wallet; `after` each wallet's own buy, sent once the launch
 *   landed; `exempt` not in the launch, but free of pons's snipe tax; `none`
 *   the deployer's dev buy only.
 * @property {"native" | "usdc" | "genius" | "pons"} quote what the amounts are in
 * @property {Array<"image" | "description" | "metadata">} needs `metadata`: the
 *   metadata URL itself, which the router neither pins nor does without
 * @property {boolean} [pins] the launch router pins the metadata JSON unless a URL is given
 * @property {number} [maxWallets] the wallets it takes, the deployer included, where fewer than MAX_WALLETS
 * @property {boolean} [noSlippage] the router takes no slippage for its first buy
 * @property {boolean} [noMetadata] nothing but the name and the ticker goes on chain
 * @property {PadOption[]} [options]
 * @property {string} txs how many transactions, as the page's summary says it
 */

const ONE_TX = "1 (launch with the dev buy)";

/** @type {Record<string, EvmPad>} */
const EVM_PADS = {
  pons: { label: "pons", note: "pons.family V2 curve: the deployer's launch; other wallets are exempt from the snipe tax", coBuys: "exempt", quote: "pons", needs: ["image", "description"], txs: "1–2 (approve, launch)" },
  flap: { label: "Flap", note: "Flap bonding curve, a tax token: the buy and sell tax go to you; Flap pins the metadata", coBuys: "none", quote: "native", needs: ["image"], txs: "1 (launch with the dev buy)" },
  genius: { label: "Genius", note: "Genius bonding curve, quoted in BNB, USDT or USDC", coBuys: "none", quote: "genius", needs: ["image", "description"], txs: "1–2 (approve, launch)" },
  clanker: { label: "Clanker", note: "Clanker v4 on Uniswap V4: every wallet's buy is inside the deploy, paid by the deployer", coBuys: "bundled", quote: "native", needs: ["image"], maxWallets: 10, txs: "1 (deploy with every buy)" },
  uniswapv2: { label: "Uniswap V2", note: "Raze's own factory: a V2 pair opened with your liquidity", coBuys: "after", quote: "native", needs: [], txs: "launch, then one buy per wallet" },
  uniswapv3: { label: "Uniswap V3", note: "Raze's own factory: a V3 pool opened with your liquidity", coBuys: "after", quote: "native", needs: [], txs: "launch, then one buy per wallet" },
  uniswapv4: { label: "Uniswap V4", note: "Raze's own factory: a V4 pool opened with your liquidity", coBuys: "after", quote: "native", needs: [], txs: "launch, then one buy per wallet" },
  doppler: { label: "Doppler", note: "Doppler multicurve on Uniswap V4; Raze pins the metadata", coBuys: "after", quote: "native", needs: ["image"], pins: true, txs: "wrap and approve, launch, then one buy per wallet" },
  lift: { label: "LIFT", note: "LIFT on Uniswap V4, quoted in USDC; Raze pins the metadata", coBuys: "after", quote: "usdc", needs: ["image"], pins: true, txs: "approve, launch, then one buy per wallet" },
  clanker5: {
    label: "Clanker v5", note: "Clanker v5 on Uniswap V4: no pool fee, a tax on every buy and sell instead, the creator's part to you", coBuys: "none", quote: "native", needs: ["image"], txs: ONE_TX,
    options: [num("buyTax", "Buy tax", "% from 1 to 10", "1", 1, 10), num("sellTax", "Sell tax", "% from 1 to 10", "1", 1, 10)],
  },
  o1: { label: "o1", note: "o1 Launchpad: the whole supply locked in a Uniswap V4 pool; Raze pins the metadata. o1 charges a launch fee: 0.001 ETH, 0.003 BNB, 0.02 OKB or 100 MON on 2026-12-28", coBuys: "none", quote: "native", needs: ["image"], pins: true, txs: ONE_TX },
  stockereum: {
    label: "Stockereum", note: "Stockereum on Uniswap V4; Raze pins the metadata. Its launch fee was 0.001 ETH on 2026-12-28", coBuys: "none", quote: "native", needs: ["image"], pins: true, txs: ONE_TX,
    options: [pick("fee", "Trading fee", "1", pct(1, 2, 3)), check("holderRewards", "Creator fees to holders, for good")],
  },
  quadra: {
    label: "Quadra", note: "Quadra on Uniswap V4: your buy is the pool's first, at its opening price; Raze pins the metadata", coBuys: "none", quote: "native", needs: ["image"], pins: true, noSlippage: true, txs: ONE_TX,
    options: [pick("fee", "Trading fee", "1", pct(1, 3))],
  },
  bags: { label: "Bags", note: "Bags' bonding curve on Robinhood Chain; the creator fees go to you", coBuys: "none", quote: "native", needs: ["metadata"], noSlippage: true, txs: ONE_TX },
  poolstrade: { label: "pools.trade", note: "pools.trade's instant launch: 1B tokens locked in a Uniswap V4 pool, the creator fees to you", coBuys: "none", quote: "native", needs: [], txs: ONE_TX },
  nadfun: { label: "nad.fun", note: "nad.fun's bonding curve; nad.fun's own site lists only tokens whose metadata it hosts", coBuys: "none", quote: "native", needs: ["metadata"], noSlippage: true, txs: ONE_TX },
  montra: {
    label: "Montra", note: "Montra on Uniswap V4: the whole supply locked in the pool", coBuys: "after", quote: "native", needs: ["metadata"], maxWallets: 16, txs: "launch, then one buy per wallet",
    options: [pick("fee", "Trading fee", "1", pct(1, 2, 3, 5, 10)), pick("feeRoute", "Creator fees", "creator", [["creator", "To you"], ["holders", "To holders"]])],
  },
  evermor: {
    label: "Evermor", note: "Evermor on Uniswap V4: 1B tokens locked in the pool; Raze pins the metadata. Its launch fee was 0.015 HYPE on 2026-12-28", coBuys: "none", quote: "native", needs: ["image"], pins: true, txs: ONE_TX,
    options: [num("fee", "Creator fee", "% up to 10", "1", 0, 10), pick("rules", "Rules", "none", [["none", "None"], ["fair", "Fair launch"]])],
  },
  ascend: {
    label: "Ascend", note: "Ascend on Uniswap V4: only the name and the ticker go on chain", coBuys: "none", quote: "native", needs: [], noMetadata: true, txs: "wrap and approve, launch",
    options: [pick("fee", "Trading fee", "1", pct(1, 2, 3, 4, 5, 6, 7, 8, 9, 10))],
  },
};

/** LIFT on Robinhood Chain takes no USDC, and its co-buys exist only as an EIP-7702 batch. */
const LIFT_ROBINHOOD = {
  ...EVM_PADS.lift,
  note: "LIFT on Uniswap V4, quoted in ETH; Raze pins the metadata",
  coBuys: /** @type {const} */ ("none"),
  quote: /** @type {const} */ ("native"),
  txs: "wrap and approve, launch",
};

/**
 * The launchpad `id` as Trade UI launches on it on `chain`, or null.
 *
 * @returns {EvmPad | null}
 */
export function evmPad(chain, id) {
  if (chain === "robinhood" && id === "lift") return LIFT_ROBINHOOD;
  return Object.hasOwn(EVM_PADS, id) ? EVM_PADS[id] : null;
}

/** Launchpads the router builds only from what the launchpad's own service signed. */
export const EVM_REFUSED = {
  fourmeme: { label: "Four.meme", why: "needs a create signed by Four.meme's own API (their login), which Trade UI does not have" },
  ignix: { label: "IGNIX", why: "needs a launch signed by IGNIX's own service with an IGNIX API key, which Trade UI does not have" },
};

/**
 * A launchpad's settings from the form, each held to its row; what the form
 * leaves out takes the default, what no row names is dropped.
 *
 * @param {{ label: string, options?: PadOption[] }} pad
 * @param {any} given
 * @param {(message: string) => Error} bad
 * @returns {Record<string, any>} numbers and choices as typed, checks as booleans
 */
export function padOptions(pad, given, bad) {
  const out = {};
  for (const o of pad.options ?? []) {
    const v = given != null && Object.hasOwn(given, o.id) ? given[o.id] : o.value;
    if (o.kind === "check") {
      out[o.id] = v === true;
    } else if (o.kind === "choice") {
      if (!o.choices.some((c) => c.id === v)) throw bad(`${pad.label}: unknown ${o.label.toLowerCase()}`);
      out[o.id] = v;
    } else if (o.kind === "text") {
      const s = typeof v === "string" ? v.trim() : "";
      if (!s || s.length > 100) throw bad(`${pad.label} needs a ${o.label}`);
      out[o.id] = s;
    } else {
      const n = String(v ?? "").trim() === "" ? NaN : Number(v);
      if (!(n >= o.min && n <= o.max)) throw bad(`${pad.label} ${o.label.toLowerCase()}: ${o.min} to ${o.max}`);
      out[o.id] = n;
    }
  }
  return out;
}
