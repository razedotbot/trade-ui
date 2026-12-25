/**
 * What a launch can be made of: one table for the Deploy page
 * (src/app/deploy/page.tsx) and the server that fills the router's request
 * and checks its answer (launch.mjs, launchEvm.mjs), so the page never
 * offers what the other side refuses. Read against the launch router's
 * catalogue and API reference on 2026-12-25.
 */

/** Wallets in one launch, the creator included. */
export const MAX_WALLETS = 50;

/** Solana's launchpads; `router` is the id in the router's catalogue where it is another one. */
export const SOL_PADS = [
  { id: "pump", label: "Pump.fun", note: "Bonding curve, SOL or USDC" },
  { id: "raydium", label: "LetsBonk", note: "Raydium LaunchLab, SOL" },
  { id: "usd1", label: "USD1", note: "Raydium LaunchLab, USD1", router: "raydium" },
  { id: "meteora", label: "Bags", note: "Meteora DBC, SOL" },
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
 * @property {Array<"image" | "description">} needs
 * @property {boolean} [pins] the launch router pins the metadata JSON unless a URL is given
 * @property {number} [maxWallets] the wallets it takes, the deployer included, where fewer than MAX_WALLETS
 * @property {string} txs how many transactions, as the page's summary says it
 */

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
