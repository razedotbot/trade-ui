import type { TokenEvent } from "../types";

/** The tokens read last, by chain and address: a token opened from a list
 *  starts from the row the list had, until its own read is in. */
const recent = new Map<string, TokenEvent>();
const MAX = 2_000;

export function rememberToken(t: TokenEvent): TokenEvent {
  const key = `${t.chain}:${t.mint_address}`;
  recent.delete(key);
  recent.set(key, t);
  if (recent.size > MAX) recent.delete(recent.keys().next().value!);
  return t;
}

export const recentToken = (chain: string, mint: string): TokenEvent | null => recent.get(`${chain}:${mint}`) ?? null;
