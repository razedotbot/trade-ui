"use client";
import { useCallback } from "react";
import { useApp } from "../contexts/AppContext";
import { useTradeSettings, useWalletTrade } from "./useWalletTrade";

/** Sells a percentage of what each wallet holds of `mint`, from `walletId`
 *  or the wallets selected in the top bar. */
export function useQuickSell(mint: string) {
  const { pushToast } = useApp();
  const settings = useTradeSettings();
  const { trade, busy } = useWalletTrade();

  const run = useCallback(async (percentage: number, walletId?: string) => {
    if (busy) return;
    if (!Number.isFinite(percentage) || percentage <= 0) {
      pushToast({ title: "ENTER AMOUNT", body: "Percentage must be greater than 0", tone: "sell" });
      return;
    }
    await trade({ side: "sell", mint, ...settings, percentage }, walletId);
  }, [busy, mint, pushToast, settings, trade]);

  return { run, busy };
}
