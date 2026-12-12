"use client";
/**
 * The quick-buy amount, per Trenches column or Discover (`scope`), or the
 * global one (no scope: the sidebar's bolt). A column that never set its own
 * amount uses the global one.
 */
import { useCallback } from "react";
import { localStore, useLocalStore, type LocalStore } from "../lib/localStore";

const BASE_KEY = "raze.quickBuyAmount";
const DEFAULT = 0.1;

// 0 is an amount (it turns quick-buy off); anything else not a number ≥ 0 is not.
const parseAmount = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;

const stores = new Map<string, LocalStore<number | null>>();

function amountStore(scope?: string): LocalStore<number | null> {
  const key = scope ? `${BASE_KEY}.${scope}` : BASE_KEY;
  let s = stores.get(key);
  if (!s) {
    s = localStore(key, parseAmount, null);
    stores.set(key, s);
  }
  return s;
}

export function useQuickBuyAmount(scope?: string): [number, (v: number) => void] {
  const own = useLocalStore(amountStore(scope), null);
  const global = useLocalStore(amountStore(), null);
  const set = useCallback((v: number) => amountStore(scope).set(v), [scope]);
  return [own ?? global ?? DEFAULT, set];
}
