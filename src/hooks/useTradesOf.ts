"use client";
import { useEffect, useState } from "react";
import { fetchPositions, fetchTrades } from "../api/client";
import { getActiveChain } from "../lib/chains";
import type { Trade } from "../types";

const NONE: Trade[] = [];

/** The last 100 trades of each of `wallets` (one address, or several joined
 *  by commas) on a token: one read per wallet. */
export function useTradesOf(mint: string, wallets: string | null): Trade[] {
  const [trades, setTrades] = useState<Trade[]>(NONE);

  useEffect(() => {
    setTrades(NONE);
    if (!wallets) return;
    let cancelled = false;
    void Promise.all(
      wallets.split(",").map((wallet) => fetchTrades(mint, { limit: 100, wallet }).then((r) => r.data, () => NONE)),
    ).then((lists) => { if (!cancelled) setTrades(lists.flat()); });
    return () => { cancelled = true; };
  }, [mint, wallets]);

  return trades;
}

/** Those of `wallets` that may have traded the token, joined by commas. Asked
 *  of the positions the trading panel reads anyway, so a token none of them
 *  traded costs no read per wallet. */
export function useTraders(mint: string, wallets: string[]): string | null {
  const [traders, setTraders] = useState<string | null>(null);
  const all = wallets.join(",");

  useEffect(() => {
    setTraders(null);
    if (!all) return;
    let cancelled = false;
    fetchPositions(mint, all.split(","), getActiveChain(), 10_000).then(
      // Null counts: the source does not know the token yet.
      (rows) => rows.filter((r) => r.buys == null || r.sells == null || r.buys + r.sells > 0).map((r) => r.wallet).join(","),
      () => all,
    ).then((found) => { if (!cancelled) setTraders(found || null); });
    return () => { cancelled = true; };
  }, [mint, all]);

  return traders;
}
