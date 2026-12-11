/**
 * The wallets of this Trade UI, as the terminal's components see them: read
 * from the vault on this Trade UI's server (src/lib/vault/client.ts), which
 * keeps the keys. A Solana wallet shows on Solana; an EVM wallet shows on
 * every EVM chain (one key, one address). Every wallet has its key.
 */
import { getActiveChain, type ChainId } from "../lib/chains";
import { evmapiGet } from "./evmapi";
import { friendlyFetchError } from "./chainError";
import { cachedWallets, type VaultWallet, type WalletFamily } from "../lib/vault/client";

/** A vault wallet as shown on one chain. */
export interface ChainWallet {
  id: string;
  /** Chain this wallet is shown on. */
  chainId: ChainId;
  pubkey: string;
  label: string | null;
  createdAt: string;
}

export function familyOf(chain: string): WalletFamily {
  return chain === "sol" ? "sol" : "evm";
}

export function toChainWallet(w: VaultWallet, chain: ChainId): ChainWallet {
  return {
    id: w.id,
    chainId: chain,
    pubkey: w.address,
    label: w.label,
    createdAt: w.createdAt,
  };
}

/** The EVM wallet a trade signs with (one key, every EVM chain). Throws a
 *  sentence the trader can act on. */
export function evmWallet(walletId: string): { id: string; address: string } {
  const w = cachedWallets().find((x) => x.id === walletId);
  if (!w) throw new Error("Wallet not found: reload the wallet list");
  if (w.family !== "evm") throw new Error("Not an EVM wallet");
  return { id: w.id, address: w.address };
}

/** Solana wallets that can sign, from the last list the server returned. */
export function solanaSigners(): Array<{ id: string; pubkey: string; label: string | null }> {
  return cachedWallets()
    .filter((w) => w.family === "sol")
    .map((w) => ({ id: w.id, pubkey: w.address, label: w.label }));
}

/** The Solana wallet a trade signs with. Throws a sentence the trader can act on. */
export function solanaWallet(walletId: string): { id: string; address: string } {
  const w = cachedWallets().find((x) => x.id === walletId);
  if (!w) throw new Error("Wallet not found: reload the wallet list");
  if (w.family !== "sol") throw new Error("Not a Solana wallet");
  return { id: w.id, address: w.address };
}

/** A `/holdings` row (and a `balance` frame of the wallet channel). */
export interface HoldingRow {
  token?: string;
  amount?: number | null;
  decimals?: number | null;
  symbol?: string | null;
  name?: string | null;
  image?: string | null;
  valueUsd?: number | null;
}

/** A token's identity and value as its holding row carries them. */
export interface HoldingInfo {
  symbol: string | null;
  name: string | null;
  image: string | null;
  valueUsd: number | null;
}

export function holdingInfo(h: HoldingRow): HoldingInfo {
  return {
    symbol: h.symbol ?? null,
    name: h.name ?? null,
    image: h.image ?? null,
    valueUsd: typeof h.valueUsd === "number" && Number.isFinite(h.valueUsd) ? h.valueUsd : null,
  };
}

/** The coin beside the rows (and a `native` frame). */
export function nativeAmount(native: unknown): number | null {
  const a = native && typeof native === "object" ? (native as { amount?: unknown }).amount : null;
  return typeof a === "number" && Number.isFinite(a) ? a : null;
}

/** `/holdings` rows and coin → the panels' balances. A coin the API does
 *  not know reads 0 (no wallet to trade from). */
export function balancesOf(rows: unknown, native: unknown): { sol: number; tokens: Array<{ mint: string; amount: number; decimals: number; info: HoldingInfo }> } {
  const list = Array.isArray(rows) ? (rows as HoldingRow[]) : [];
  const tokens = list.map((h) => ({
    mint: String(h.token || ""),
    amount: Number(h.amount || 0),
    decimals: typeof h.decimals === "number" ? h.decimals : 0,
    info: holdingInfo(h),
  })).filter((t) => t.mint && t.amount > 0);
  return { sol: nativeAmount(native) ?? 0, tokens };
}

type BalanceEntry =
  | { ok: true; balances: { sol: number; tokens: Array<{ mint: string; amount: number; decimals: number; info: HoldingInfo }> } }
  | { ok: false; error: string };

/**
 * Native balance and holdings per wallet: one `/holdings` read each (the
 * coin rides beside the rows as `native`), through the same-origin proxy.
 * Amounts in whole coins and tokens, decimals from the rows.
 */
export async function fetchBalances(walletIds?: string[]): Promise<{ balances: Record<string, BalanceEntry> }> {
  const chain = getActiveChain() as ChainId;
  const targets = cachedWallets().filter(
    (w) => w.family === familyOf(chain) && (!walletIds?.length || walletIds.includes(w.id)),
  );
  const balances: Record<string, BalanceEntry> = {};
  await Promise.all(targets.map(async (w) => {
    try {
      const holdings = await evmapiGet<HoldingRow[]>(
        `/wallets/${chain}/${encodeURIComponent(w.address)}/holdings`,
        { limit: 100 },
      );
      balances[w.id] = { ok: true, balances: balancesOf(holdings.data, holdings.native) };
    } catch (e) {
      balances[w.id] = { ok: false, error: friendlyFetchError(e) };
    }
  }));
  return { balances };
}
