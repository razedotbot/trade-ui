"use client";
import { useEffect, useState } from "react";
import { fetchTokenInfo } from "../api/client";
import { RazeWebSocket } from "../api/websocket";
import { defined, num } from "../api/mappers";
import { friendlyFetchError } from "../api/chainError";
import { getActiveChain } from "../lib/chains";
import { recentToken } from "../lib/recentTokens";
import type { TokenEvent } from "../types";

/**
 * A token's full row for its page: one read (identity, stats, safety,
 * launchpad), kept live by the `token` channel. Until it is in, the row of the
 * list the token was opened from. The page's components each hold this hook;
 * the API client shares the one read.
 */
export function useTokenInfo(mint: string | null) {
  const [info, setInfo] = useState<TokenEvent | null>(() => (mint ? recentToken(getActiveChain(), mint) : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInfo(mint ? recentToken(getActiveChain(), mint) : null);
    if (!mint) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetchTokenInfo(mint)
      .then((token) => { if (!cancelled) setInfo(token); })
      .catch((e) => {
        if (!cancelled) {
          setInfo(null);
          setError(friendlyFetchError(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mint]);

  // Live: the API's `token` channel — a `tick` (price, market cap, liquidity)
  // on every trade and the whole Token again every ≤15 s while it trades
  // (holders, 24h stats, curve). Coalesced to one render a second: several
  // components on a token page each hold this hook.
  useEffect(() => {
    if (!mint) return;
    const ws = RazeWebSocket.getInstance();
    ws.connect();
    ws.subscribeToken(mint, ["token"], { sse: true });
    let pending: Partial<TokenEvent> = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const patch = pending;
      pending = {};
      setInfo((prev) => (prev && prev.mint_address === mint ? { ...prev, ...patch } : prev));
    };
    const queue = (patch: Partial<TokenEvent>) => {
      Object.assign(pending, defined(patch));
      if (timer == null) timer = setTimeout(flush, 1_000);
    };
    const offTick = ws.on("tick", (msg) => {
      if (msg.tokenMint !== mint) return;
      queue({
        priceUsd: num(msg.priceUsd),
        marketCap: num(msg.marketCapUsd),
        lastPrice: num(msg.lastPrice),
        liquidity: num(msg.liquidityUsd),
      });
    });
    const offToken = ws.on("token", (msg) => {
      if (msg.tokenMint !== mint || !msg.token) return;
      const t = msg.token as TokenEvent;
      queue({
        priceUsd: t.priceUsd,
        windows: t.windows,
        marketCap: t.marketCap,
        lastPrice: t.lastPrice,
        liquidity: t.liquidity,
        holders: t.holders,
        priceChange: t.priceChange,
        volume24h: t.volume24h,
        totalSolVolume: t.totalSolVolume,
        tradeCount: t.tradeCount,
        buyCount: t.buyCount,
        sellCount: t.sellCount,
        graduationPercent: t.graduationPercent,
        graduationMarketCapUsd: t.graduationMarketCapUsd,
        migrated_at: t.migrated_at,
        bundlePercentage: t.bundlePercentage,
        sniperPercentage: t.sniperPercentage,
      });
    });
    return () => {
      offTick();
      offToken();
      if (timer != null) clearTimeout(timer);
      ws.unsubscribeToken(mint, ["token"], { sse: true });
    };
  }, [mint]);

  return { info, loading, error };
}
