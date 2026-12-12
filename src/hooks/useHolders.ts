"use client";
import { fetchHolders } from "../api/client";
import type { Holder } from "../types";
import { useLiveTokenList } from "./useLiveTokenList";

/**
 * A token's 100 largest holders, as the API gives them (shares included:
 * null when not measured), replaced by the `holders` channel whenever the
 * API's list changes (at most every 10 s while the token trades).
 */
export function useHolders(mint: string | null) {
  const { rows, loading, error } = useLiveTokenList<Holder>(mint, "holders", fetchHolders);
  return { holders: rows, loading, error };
}
