"use client";
/**
 * One trade sent from several wallets at once (one trade each), with the
 * toasts that report it: the trading panel, quick-buy and quick-sell.
 */
import { demoBlocked, isDemo } from "../lib/demo";
import React, { useCallback, useMemo, useState } from "react";
import { DEFAULT_SLIPPAGE_BPS, executeLocalTrade, type TradeBody } from "../api/localTrade";
import { useApp } from "../contexts/AppContext";
import { PREF_KEYS } from "../components/TradingPanel/presets";
import { explorerTxUrl, getActiveChain, type ChainId } from "../lib/chains";
import { askAboutLoss, NotAccepted } from "../lib/swap/execute";
import { cachedWallets } from "../lib/vault/client";
import { familyOf } from "../api/vaultWallets";
import { shortAddr } from "../lib/format";
import { useUserPreference } from "./useUserPreference";
import { activeWalletIdsFor, useUserWallets } from "./useUserWallets";

export const MIN_PRIORITY_FEE_LAMPORTS = 100_000;

export const useSlippage = () => useUserPreference<number>(PREF_KEYS.slippageBps, DEFAULT_SLIPPAGE_BPS);
export const usePriorityFee = () => useUserPreference<number>(PREF_KEYS.transactionsFee, MIN_PRIORITY_FEE_LAMPORTS);

/** The slippage and priority fee set in Settings → Trading. */
export function useTradeSettings() {
  const [slippageBps] = useSlippage();
  const [transactionsFeeLamports] = usePriorityFee();
  return useMemo(() => ({ slippageBps, transactionsFeeLamports }), [slippageBps, transactionsFeeLamports]);
}

export function useWalletTrade() {
  const { pushToast } = useApp();
  const userWallets = useUserWallets();
  const [busy, setBusy] = useState(false);

  /** Trades `body` from `walletId`, else from the wallets selected in the
   *  top bar, on `chain` (the open one by default; another chain trades with
   *  the wallets selected for it). Resolves once every wallet's trade settled. */
  const trade = useCallback(async (body: Omit<TradeBody, "walletId">, walletId?: string, chain: ChainId = getActiveChain()) => {
    if (isDemo()) {
      demoBlocked(body.side === "buy" ? "To buy" : "To sell");
      return;
    }
    const elsewhere = chain !== getActiveChain();
    const wallets: Array<{ id: string; displayLabel: string }> = elsewhere
      ? cachedWallets()
        .filter((w) => w.family === familyOf(chain) && (walletId ? w.id === walletId : activeWalletIdsFor(chain).includes(w.id)))
        .map((w) => ({ id: w.id, displayLabel: w.label || `Wallet ${w.address.slice(0, 4)}` }))
      : walletId
        ? userWallets.wallets.filter((w) => w.id === walletId)
        : userWallets.activeWallets;
    if (wallets.length === 0) {
      pushToast({ title: "NO WALLET", body: "Pick the wallets that trade in the top bar, or add one in Portfolio.", tone: "sell" });
      return;
    }
    setBusy(true);
    try {
      const accept = askAboutLoss((question) => window.confirm(question));
      const results = await Promise.allSettled(wallets.map((w) => executeLocalTrade({ ...body, walletId: w.id }, chain, accept)));
      const ok: string[] = [];
      results.forEach((r, i) => {
        if (r.status === "fulfilled") {
          ok.push(r.value.signature);
          return;
        }
        if (r.reason instanceof NotAccepted) return;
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
            ? <a href={explorerTxUrl(ok[0], chain)} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>tx {shortAddr(ok[0], 6)} ↗</a>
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
