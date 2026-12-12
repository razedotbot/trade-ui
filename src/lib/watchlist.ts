"use client";
/**
 * The watchlist: the tokens the user starred, shown in the ticker bar. Each
 * entry keeps the token's row as it was when starred, so it renders at once;
 * live prices come from the usual streams. Kept in localStorage, so it
 * survives reloads and follows across tabs.
 */
import { useMemo } from "react";
import { useChain } from "../contexts/ChainContext";
import { coerceChainId, getActiveChain, type ChainId } from "./chains";
import { localStore, optString, parseMap, useLocalStore } from "./localStore";
import type { TokenEvent } from "../types";

interface WatchlistEntry {
  mint: string;
  addedAt: string; // ISO timestamp
  chainId: ChainId; // entries from before chains were recorded are Solana
  snapshot: TokenEvent;
}

type WatchMap = Record<string, WatchlistEntry>;

const EMPTY: WatchMap = {};

function isTokenEvent(v: unknown): v is TokenEvent {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return typeof e.mint_address === "string" && e.mint_address.length > 0;
}

const store = localStore<WatchMap>(
  "trade.watchlist.v1",
  parseMap((e) =>
    isTokenEvent(e.snapshot)
      ? {
          mint: optString(e.mint) ?? e.snapshot.mint_address,
          addedAt: optString(e.addedAt) ?? new Date().toISOString(),
          chainId: coerceChainId(e.chainId),
          snapshot: e.snapshot,
        }
      : null,
  ),
  EMPTY,
);

/** Star a token. Starring it again refreshes its row and keeps its place. */
export function addToWatchlist(snapshot: TokenEvent) {
  const mint = snapshot?.mint_address?.trim();
  if (!mint) return;
  store.update((prev) => ({
    ...prev,
    [mint]: {
      mint,
      addedAt: prev[mint]?.addedAt ?? new Date().toISOString(),
      chainId: prev[mint]?.chainId ?? getActiveChain(),
      snapshot: { ...snapshot, mint_address: mint },
    },
  }));
}

export function removeFromWatchlist(mint: string) {
  if (!mint || !(mint in store.get())) return;
  store.update((prev) => {
    const next = { ...prev };
    delete next[mint];
    return next;
  });
}

/** Whether `mint` is starred (on any chain: addresses do not collide). */
export function useIsWatched(mint: string): boolean {
  return useLocalStore(store, EMPTY)[mint] !== undefined;
}

/** The open chain's starred tokens, newest first. */
export function useWatchlistEntries(): WatchlistEntry[] {
  const map = useLocalStore(store, EMPTY);
  const { chainId } = useChain();
  return useMemo(
    () =>
      Object.values(map)
        .filter((e) => e.chainId === chainId)
        .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt)),
    [map, chainId],
  );
}
