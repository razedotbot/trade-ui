/**
 * Quote assets accepted as the "pay with" input for buys and the "receive"
 * output for sells, per chain.
 *
 * `mint: null` is the native sentinel — the chain's native gas asset (SOL on
 * Solana). The trade routes omit `inputMint`/`outputMint` for it and fall
 * back to the native SOL path on the Raze router.
 *
 * The active chain is read from the module-level mirror in `chains.ts` (same
 * pattern the data fetchers use). A chain switch sets it, then mounts the
 * whole tree again (ChainContext), so `getActiveChain()` is correct at render
 * time and callers don't have to thread `chain` through. Do not read it at
 * module init: that runs once per page load, not per chain.
 */
import { type ChainId, getActiveChain } from "./chains.ts";

export interface QuoteMint {
  /** UI label shown in the cycler. */
  label: string;
  /** Mint/token address as the API spells it (EVM in lowercase: balances are
   *  read by it), or null for the chain's native asset. */
  mint: string | null;
  /** Token decimals — used to convert UI amounts to raw units for buys. */
  decimals: number;
}

const QUOTE_MINTS_BY_CHAIN: Record<ChainId, QuoteMint[]> = {
  sol: [
    { label: "SOL",  mint: null,                                            decimals: 9 },
    { label: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
    { label: "USD1", mint: "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB",  decimals: 6 },
  ],
  eth: [
    { label: "ETH", mint: null, decimals: 18 },
    { label: "USDC", mint: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
  ],
  bsc: [
    { label: "BNB", mint: null, decimals: 18 },
    { label: "USDC", mint: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18 },
  ],
  base: [
    { label: "ETH", mint: null, decimals: 18 },
    { label: "USDC", mint: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
  ],
  robinhood: [
    { label: "ETH", mint: null, decimals: 18 },
    { label: "USDG", mint: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", decimals: 6 },
  ],
  // Arc's gas coin is USDC (18 decimals as the native coin).
  arc: [
    { label: "USDC", mint: null, decimals: 18 },
  ],
  xlayer: [
    { label: "OKB", mint: null, decimals: 18 },
    { label: "USDT0", mint: "0x779ded0c9e1022225f8e0630b35a9b54be713736", decimals: 6 },
  ],
  monad: [
    { label: "MON", mint: null, decimals: 18 },
    { label: "USDC", mint: "0x754704bc059f8c67012fed69bc8a327a5aafb603", decimals: 6 },
  ],
  elysium: [
    { label: "HYPE", mint: null, decimals: 18 },
  ],
};

/** Quote assets available on `chain` (defaults to the active chain). */
export function quoteMints(chain: ChainId = getActiveChain()): QuoteMint[] {
  return QUOTE_MINTS_BY_CHAIN[chain] ?? QUOTE_MINTS_BY_CHAIN.sol;
}

/** The default ("native") quote for `chain`. */
export function defaultQuoteMint(chain: ChainId = getActiveChain()): QuoteMint {
  return quoteMints(chain)[0];
}

/** Resolve a stored label to a quote on `chain`; falls back to the native
 *  quote so an unknown/stale label cleanly resolves to that chain's quote
 *  instead of showing nothing. */
export function findQuoteMint(label: string, chain: ChainId = getActiveChain()): QuoteMint {
  const list = quoteMints(chain);
  return list.find((m) => m.label === label) ?? list[0];
}

