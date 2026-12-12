"use client";
/**
 * The dev wallets (token creators) the user hid: their tokens are left out of
 * the Trenches columns. Kept in localStorage, so it survives reloads and
 * follows across tabs.
 */
import { useMemo } from "react";
import { localStore, optString, parseMap, useLocalStore } from "./localStore";

interface DevMeta {
  label?: string;            // free-form label saved by the user
  lastTokenSymbol?: string;  // last token seen for this dev
  lastTokenName?: string;
  lastTokenMint?: string;
}

interface HiddenDevEntry extends DevMeta {
  address: string;
  hiddenAt: string;          // ISO timestamp
}

type HiddenMap = Record<string, HiddenDevEntry>;

const EMPTY: HiddenMap = {};

const store = localStore<HiddenMap>(
  "trade.hiddenDevs.v1",
  parseMap((e) =>
    typeof e.address === "string"
      ? {
          address: e.address,
          hiddenAt: optString(e.hiddenAt) ?? new Date().toISOString(),
          label: optString(e.label),
          lastTokenSymbol: optString(e.lastTokenSymbol),
          lastTokenName: optString(e.lastTokenName),
          lastTokenMint: optString(e.lastTokenMint),
        }
      : null,
  ),
  EMPTY,
);

/** Hide every token `address` creates. */
export function hideDev(address: string, meta?: DevMeta) {
  if (!address) return;
  store.update((prev) => ({
    ...prev,
    [address]: { address, hiddenAt: new Date().toISOString(), ...meta },
  }));
}

/** The dev wallets the user hid, for filtering. */
export function useHiddenDevAddresses(): Set<string> {
  const hidden = useLocalStore(store, EMPTY);
  return useMemo(() => new Set(Object.keys(hidden)), [hidden]);
}
