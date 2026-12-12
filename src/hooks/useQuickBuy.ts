"use client";
import { useCallback } from "react";
import { useApp } from "../contexts/AppContext";
import { useBuyQuoteMint } from "./useBuyQuoteMint";
import { useTradeSettings, useWalletTrade } from "./useWalletTrade";

/** Buys `mint` for an amount of the quote asset picked in Settings (SOL,
 *  USDC, …), from `walletId` or the wallets selected in the top bar. */
export function useQuickBuy(mint: string) {
  const { pushToast } = useApp();
  const [quote] = useBuyQuoteMint();
  const settings = useTradeSettings();
  const { trade, busy } = useWalletTrade();

  const run = useCallback(async (amount: number, walletId?: string) => {
    if (busy) return;
    if (!Number.isFinite(amount) || amount <= 0) {
      pushToast({ title: "ENTER AMOUNT", body: "Amount must be greater than 0" });
      return;
    }
    // A token quote (USDC, …) is paid in its raw units, the coin by amount.
    const pay = quote.mint !== null
      ? { inputMint: quote.mint, inputAmountRaw: Math.max(1, Math.floor(amount * 10 ** quote.decimals)) }
      : { solAmount: amount };
    await trade({ side: "buy", mint, ...settings, ...pay }, walletId);
  }, [busy, mint, pushToast, quote, settings, trade]);

  return { run, busy };
}
