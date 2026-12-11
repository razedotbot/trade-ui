"use client";
import { useEffect, useState } from "react";
import { fetchNativePrices, nativeUsdOf, nativeUsdSync, onNativePrices } from "../api/native";
import { RazeWebSocket } from "../api/websocket";
import { CHAIN_CHANGED_EVENT, NATIVE_KEYS, type NativeKey } from "../lib/chains";

/**
 * Spot price of the active chain's native coin (SOL, ETH, BNB, OKB…) in USD —
 * one module-level feed shared by every hook instance.
 *
 * Live: the WebSocket's `prices` channel pushes each change into the native
 * store (`api/native`), which notifies here. REST `/prices` only primes it
 * once; nothing polls.
 */

let cachedPrice: number | null = null;
let feedStarted = false;
const listeners = new Set<(price: number | null) => void>();

/** Every chain's coin together, keyed as the API's `/prices` (Base and
 *  Robinhood price in ETH, Arc in USDC). */
export type NativeSpots = Record<NativeKey, number | null>;

const EMPTY_SPOTS = Object.fromEntries(NATIVE_KEYS.map((k) => [k, null])) as NativeSpots;
let cachedSpots: NativeSpots = EMPTY_SPOTS;
const spotListeners = new Set<(spots: NativeSpots) => void>();

/** Five significant digits: stable on screen, and exact enough for a coin
 *  worth less than a cent (MON). Rounding to cents made MON $0.01 and every
 *  USD figure on Monad ~50% off. */
function normalizeSpotUsd(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Number(raw.toPrecision(5));
}

function emitPrice(raw: number, force = false) {
  const price = normalizeSpotUsd(raw);
  if (price == null) return;
  // Ignore churn below 0.01%.
  if (!force && cachedPrice != null && Math.abs(price - cachedPrice) < cachedPrice * 1e-4) return;
  cachedPrice = price;
  listeners.forEach((listener) => listener(cachedPrice));
}

function readSpots(): NativeSpots {
  return Object.fromEntries(NATIVE_KEYS.map((k) => [k, normalizeSpotUsd(nativeUsdOf(k))])) as NativeSpots;
}

function sameSpots(a: NativeSpots, b: NativeSpots): boolean {
  return NATIVE_KEYS.every((k) => a[k] === b[k]);
}

function emitSpots() {
  const next = readSpots();
  if (sameSpots(next, cachedSpots)) return;
  cachedSpots = next;
  spotListeners.forEach((listener) => listener(cachedSpots));
}

function startSolPriceFeed() {
  if (feedStarted) return;
  feedStarted = true;

  onNativePrices(() => {
    emitPrice(nativeUsdSync());
    emitSpots();
  });
  void fetchNativePrices().then(() => {
    emitPrice(nativeUsdSync());
    emitSpots();
  }).catch(() => {});

  // Holds the `prices` channel (RazeWebSocket.connect subscribes it).
  RazeWebSocket.getInstance().connect();

  if (typeof window !== "undefined") {
    // A chain switch changes which coin this is.
    window.addEventListener(CHAIN_CHANGED_EVENT, () => emitPrice(nativeUsdSync(), true));
  }
}

export function useSolPrice() {
  const [price, setPrice] = useState<number | null>(cachedPrice);

  useEffect(() => {
    startSolPriceFeed();
    const listener = (next: number | null) => setPrice(next);
    listeners.add(listener);
    if (cachedPrice != null) setPrice(cachedPrice);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return price;
}

/** Every chain coin in USD, from the same feed as `useSolPrice`. */
export function useNativeSpots(): NativeSpots {
  const [spots, setSpots] = useState<NativeSpots>(cachedSpots);

  useEffect(() => {
    startSolPriceFeed();
    const listener = (next: NativeSpots) => setSpots(next);
    spotListeners.add(listener);
    if (!sameSpots(cachedSpots, EMPTY_SPOTS)) setSpots(cachedSpots);
    return () => {
      spotListeners.delete(listener);
    };
  }, []);

  return spots;
}
