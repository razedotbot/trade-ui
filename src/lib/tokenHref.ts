import { addressKey } from "./address";
import { getActiveChain, type ChainId } from "./chains";

export function tokenHref(address: string, chain?: string | null): string {
  const c = (chain || getActiveChain()).toLowerCase();
  return `/token/${c}/${encodeURIComponent(address)}`;
}

/** The token a path opens, its address as the API spells it (a link may carry
 *  an EVM checksum: balances and trades are read by the lowercase form). */
export function parseTokenPath(pathname: string): { chain: ChainId | string; address: string } | null {
  if (!pathname.startsWith("/token/")) return null;
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length >= 3) {
    return { chain: parts[1]!, address: addressKey(decodeURIComponent(parts[2]!)) };
  }
  if (parts.length === 2) {
    return { chain: getActiveChain(), address: addressKey(decodeURIComponent(parts[1]!)) };
  }
  return null;
}
