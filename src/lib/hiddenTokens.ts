"use client";
/**
 * The tokens the user hid: left out of every list (Portfolio holdings and
 * activity, the Trenches columns, Discover, the sidebar, the ticker). Kept in
 * localStorage, so it survives reloads and follows across tabs.
 */
import { useMemo } from "react";
import { localStore, optString, parseMap, useLocalStore } from "./localStore";

interface HiddenTokenEntry {
  mint: string;
  hiddenAt: string;          // ISO timestamp
  symbol?: string;           // last known symbol (for the manager UI)
  name?: string;             // last known name
}

type HiddenMap = Record<string, HiddenTokenEntry>;

const EMPTY: HiddenMap = {};

const store = localStore<HiddenMap>(
  "trade.hiddenTokens.v1",
  parseMap((e) =>
    typeof e.mint === "string"
      ? {
          mint: e.mint,
          hiddenAt: optString(e.hiddenAt) ?? new Date().toISOString(),
          symbol: optString(e.symbol),
          name: optString(e.name),
        }
      : null,
  ),
  EMPTY,
);

/** Leave `mint` out of every list. */
export function hideToken(mint: string, meta?: { symbol?: string; name?: string }) {
  if (!mint) return;
  store.update((prev) => ({
    ...prev,
    [mint]: { mint, hiddenAt: new Date().toISOString(), symbol: meta?.symbol, name: meta?.name },
  }));
}

export function unhideToken(mint: string) {
  if (!mint || !(mint in store.get())) return;
  store.update((prev) => {
    const next = { ...prev };
    delete next[mint];
    return next;
  });
}

/** The mints the user hid, for filtering. */
export function useHiddenMints(): Set<string> {
  const hidden = useLocalStore(store, EMPTY);
  return useMemo(() => new Set(Object.keys(hidden)), [hidden]);
}

/** Whether the user hid `mint`. */
export function useIsTokenHidden(mint: string): boolean {
  return useLocalStore(store, EMPTY)[mint] !== undefined;
}
