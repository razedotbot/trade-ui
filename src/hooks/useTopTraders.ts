"use client";
import { fetchTopTraders } from "../api/client";
import type { TopTrader } from "../types";
import { useLiveTokenList } from "./useLiveTokenList";

/**
 * A token's top traders, as the API ranks them (its PnL), replaced by the
 * `traders` channel whenever the API's list changes (at most every 15 s
 * while the token trades).
 */
export function useTopTraders(mint: string | null) {
  const { rows, loading, error } = useLiveTokenList<TopTrader>(mint, "traders", fetchTopTraders);
  return { traders: rows, loading, error };
}
