"use client";
/**
 * One trade sent from several wallets at once (one trade each), with the
 * toasts that report it: the trading panel, quick-buy and quick-sell.
 */
import React, { useCallback, useMemo, useState } from "react";
import { executeLocalTrade, type TradeBody } from "../api/localTrade";
import { useApp } from "../contexts/AppContext";
import { PREF_KEYS } from "../components/TradingPanel/presets";
import { explorerTxUrl } from "../lib/chains";
import { shortAddr } from "../lib/format";
import { useUserPreference } from "./useUserPreference";
import { useUserWallets, type UserWallet } from "./useUserWallets";

export const DEFAULT_SLIPPAGE_BPS = 100;
export const MIN_TRANSACTIONS_FEE_LAMPORTS = 100_000;

/** The slippage and priority fee set in Settings → Trading. */
export function useTradeSettings() {
  const [slippageBps] = useUserPreference<number>(PREF_KEYS.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const [transactionsFeeLamports] = useUserPreference<number>(PREF_KEYS.transactionsFee, MIN_TRANSACTIONS_FEE_LAMPORTS);
  return useMemo(() => ({ slippageBps, transactionsFeeLamports }), [slippageBps, transactionsFeeLamports]);
}

export function useWalletTrade() {
  const { pushToast } = useApp();
  const userWallets = useUserWallets();
  const [busy, setBusy] = useState(false);

  /** Trades `body` from `walletId`, else from the wallets selected in the
   *  top bar. Resolves once every wallet's trade settled. */
  const trade = useCallback(async (body: Omit<TradeBody, "walletId">, walletId?: string) => {
    const wallets: UserWallet[] = walletId
      ? userWallets.wallets.filter((w) => w.id === walletId)
      : userWallets.activeWallets;
    if (wallets.length === 0) {
      pushToast({ title: "NO WALLET", body: "Pick the wallets that trade in the top bar, or add one in Portfolio.", tone: "sell" });
      return;
    }
    setBusy(true);
    try {
      const results = await Promise.allSettled(wallets.map((w) => executeLocalTrade({ ...body, walletId: w.id })));
      const ok: string[] = [];
      results.forEach((r, i) => {
        if (r.status === "fulfilled") {
          ok.push(r.value.signature);
          return;
        }
        const why = r.reason instanceof Error ? r.reason.message : String(r.reason);
        pushToast({
          title: wallets.length > 1 ? "WALLET FAILED" : "TRADE FAILED",
          body: wallets.length > 1 ? `${wallets[i].displayLabel}: ${why}` : why,
          tone: "sell",
          duration: 8000,
        });
      });
      if (ok.length > 0) {
        pushToast({
          title: `${body.side === "buy" ? "BUY" : "SELL"} CONFIRMED`,
          body: ok.length === 1
            ? <a href={explorerTxUrl(ok[0])} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>tx {shortAddr(ok[0], 6)} ↗</a>
            : `${ok.length}/${wallets.length} wallets`,
          tone: body.side,
          duration: 7000,
        });
        void userWallets.refreshBalances();
      }
    } finally {
      setBusy(false);
    }
  }, [pushToast, userWallets]);

  return { trade, busy };
}
