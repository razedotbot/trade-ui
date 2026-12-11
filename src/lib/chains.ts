// Chain registry for the self-hosted UI. Slugs, names, network ids and the
// native coin match the API's GET /chains.

export const CHAIN_IDS = ["sol", "eth", "bsc", "base", "robinhood", "arc", "xlayer", "monad", "elysium"] as const;
export type ChainId = (typeof CHAIN_IDS)[number];
export type ChainFamily = "solana" | "evm";

export interface Chain {
  id: ChainId;
  label: string;
  name: string;
  family: ChainFamily;
  networkId: number;
  /** The native coin as the API's `/prices` keys it (`native` in /chains). */
  native: NativeKey;
  /** The native coin's symbol. */
  symbol: string;
}

/** The API's names for the chains' coins (`/prices`, `native` in /chains). */
export type NativeKey = "sol" | "eth" | "bnb" | "usdc" | "okb" | "mon" | "hype";
export const NATIVE_KEYS: readonly NativeKey[] = ["sol", "eth", "bnb", "usdc", "okb", "mon", "hype"];

export const CHAINS: Record<ChainId, Chain> = {
  sol: { id: "sol", label: "SOL", name: "Solana", family: "solana", networkId: 101, native: "sol", symbol: "SOL" },
  eth: { id: "eth", label: "ETH", name: "Ethereum", family: "evm", networkId: 1, native: "eth", symbol: "ETH" },
  bsc: { id: "bsc", label: "BSC", name: "BNB Chain", family: "evm", networkId: 56, native: "bnb", symbol: "BNB" },
  base: { id: "base", label: "BASE", name: "Base", family: "evm", networkId: 8453, native: "eth", symbol: "ETH" },
  robinhood: { id: "robinhood", label: "HOOD", name: "Robinhood Chain", family: "evm", networkId: 4663, native: "eth", symbol: "ETH" },
  arc: { id: "arc", label: "ARC", name: "Arc", family: "evm", networkId: 5042, native: "usdc", symbol: "USDC" },
  xlayer: { id: "xlayer", label: "XLAYER", name: "X Layer", family: "evm", networkId: 196, native: "okb", symbol: "OKB" },
  monad: { id: "monad", label: "MONAD", name: "Monad", family: "evm", networkId: 143, native: "mon", symbol: "MON" },
  elysium: { id: "elysium", label: "ELYSIUM", name: "Elysium", family: "evm", networkId: 99901, native: "hype", symbol: "HYPE" },
};

export const CHAIN_LIST: Chain[] = CHAIN_IDS.map((id) => CHAINS[id]);

export function nativeSymbol(id: ChainId): string {
  return CHAINS[id]?.symbol ?? "SOL";
}

export function nativePriceKey(id: ChainId): NativeKey {
  return CHAINS[id]?.native ?? "sol";
}

export function chainFamily(id: ChainId): ChainFamily {
  return CHAINS[id]?.family ?? "solana";
}

export function isEvmChain(id: ChainId): boolean {
  return chainFamily(id) === "evm";
}

/** Whether the terminal trades on `id`: Solana on the Solana router, the EVM
 *  chains on the EVM router (src/api/localTrade.ts). Every chain does. */
export function swapsOn(id: ChainId = getActiveChain()): boolean {
  return isChainId(id);
}

export function coerceChainId(v: unknown): ChainId {
  if (typeof v === "string" && isChainId(v)) return v;
  if (typeof v === "number") {
    const hit = CHAIN_LIST.find((c) => c.networkId === v);
    if (hit) return hit.id;
  }
  return "sol";
}

/** DexScreener URL slug (`sol` → `solana`); the others are the API's. */
export function dexscreenerSlug(id: ChainId): string {
  switch (id) {
    case "sol": return "solana";
    case "eth": return "ethereum";
    default: return id;
  }
}

type ExplorerKind = "token" | "account" | "tx";

const EXPLORER: Record<ChainId, { base: string; name: string; accountPath: string }> = {
  sol: { base: "https://solscan.io", name: "Solscan", accountPath: "account" },
  eth: { base: "https://etherscan.io", name: "Etherscan", accountPath: "address" },
  bsc: { base: "https://bscscan.com", name: "BscScan", accountPath: "address" },
  base: { base: "https://basescan.org", name: "Basescan", accountPath: "address" },
  robinhood: { base: "https://robinhoodchain.blockscout.com", name: "Blockscout", accountPath: "address" },
  arc: { base: "https://explorer.arc.io", name: "Arc Explorer", accountPath: "address" },
  xlayer: { base: "https://www.oklink.com/x-layer", name: "OKLink", accountPath: "address" },
  monad: { base: "https://monadscan.com", name: "MonadScan", accountPath: "address" },
  elysium: { base: "https://elysium.kinetiq.xyz/explorer", name: "Elysium Explorer", accountPath: "address" },
};

export function explorerUrl(kind: ExplorerKind, value: string, id: ChainId = getActiveChain()): string {
  const spec = EXPLORER[id] ?? EXPLORER.sol;
  const path = kind === "account" ? spec.accountPath : kind;
  return `${spec.base}/${path}/${encodeURIComponent(value)}`;
}

export function explorerAccountUrl(address: string, id?: ChainId): string {
  return explorerUrl("account", address, id);
}

export function explorerTxUrl(signature: string, id?: ChainId): string {
  return explorerUrl("tx", signature, id);
}

export function explorerName(id: ChainId = getActiveChain()): string {
  return (EXPLORER[id] ?? EXPLORER.sol).name;
}

export const CHAIN_STORAGE_KEY = "raze.chain";
export const CHAIN_CHANGED_EVENT = "raze:chain-changed";

let activeChain: ChainId | null = null;

export function getActiveChain(): ChainId {
  if (activeChain === null) activeChain = readStoredChain() ?? "sol";
  return activeChain;
}

export function setActiveChain(id: ChainId): void {
  activeChain = id;
}

export function isChainId(value: string): value is ChainId {
  return (CHAIN_IDS as readonly string[]).includes(value);
}

export function readStoredChain(): ChainId | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CHAIN_STORAGE_KEY);
    if (raw && isChainId(raw)) return raw;
  } catch {
    /* ignore */
  }
  return null;
}

export function writeStoredChain(id: ChainId): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CHAIN_STORAGE_KEY, id);
    releaseBodyPointerCapture();
    window.dispatchEvent(new CustomEvent(CHAIN_CHANGED_EVENT, { detail: { chainId: id } }));
  } catch {
    /* ignore */
  }
}

export function releaseBodyPointerCapture(): void {
  if (typeof document === "undefined") return;
  document.body.style.pointerEvents = "";
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
}
