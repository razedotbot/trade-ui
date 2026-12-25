"use client";
import { useEffect, useMemo, useState } from "react";
import { fetchPositions, type TokenPosition } from "../api/client";
import { RazeWebSocket } from "../api/websocket";
import { useChain } from "../contexts/ChainContext";
import { addressKey } from "../lib/address";
import { useUserWallets } from "./useUserWallets";

/** The vault's position in one token, in USD as the API measures it: bought
 *  and sold at the time of each swap, the holding at today's price, PnL
 *  realized plus unrealized. Null while unknown. */
export interface TokenPnlData {
  bought: number | null;
  sold: number | null;
  holding: number | null;
  pnl: number | null;
  loading: boolean;
}

const UNKNOWN: TokenPnlData = { bought: null, sold: null, holding: null, pnl: null, loading: false };

/** Wait after a swap or balance change before reading again (several frames
 *  of one transaction make one read). */
const REREAD_MS = 1_500;

const sum = (xs: Array<number | null>): number | null =>
  xs.some((x) => x != null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null;

/** Per-token PnL on the trading panel: the positions of every wallet of the
 *  vault on this chain (not only the active ones). When the wallet channel
 *  reports a swap or a balance change of this token, the wallets it moved are
 *  read again. */
export function useTokenPnl(mint: string): TokenPnlData {
  const { chainId } = useChain();
  const { wallets } = useUserWallets();
  const all = useMemo(() => wallets.map((w) => addressKey(w.pubkey)).join(","), [wallets]);
  const [data, setData] = useState<TokenPnlData>(UNKNOWN);

  useEffect(() => {
    if (!mint || !all) {
      setData(UNKNOWN);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const positions = new Map<string, TokenPosition>();
    const moved = new Set<string>();
    const read = (addresses: string[], ttlMs = 0) => {
      fetchPositions(mint, addresses, chainId, ttlMs)
        .then((rows) => {
          if (cancelled) return;
          for (const r of rows) positions.set(addressKey(r.wallet), r);
          const held = [...positions.values()];
          setData({
            bought: sum(held.map((r) => r.boughtUsd)),
            sold: sum(held.map((r) => r.soldUsd)),
            holding: sum(held.map((r) => r.valueUsd)),
            pnl: sum(held.map((r) => r.totalPnlUsd)),
            loading: false,
          });
        })
        .catch(() => { if (!cancelled) setData((d) => ({ ...d, loading: false })); });
    };
    setData((d) => ({ ...d, loading: true }));
    // The first answer may be the one the chart marks asked for (useTraders).
    read(all.split(","), 10_000);

    const mine = addressKey(mint);
    const soon = (wallet: unknown) => {
      moved.add(addressKey(String(wallet)));
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const addresses = all.split(",").filter((a) => moved.has(a));
        moved.clear();
        if (addresses.length) read(addresses);
      }, REREAD_MS);
    };
    // The wallet channel is held by the wallets provider (and by the tracker,
    // for wallets that are not ours).
    const ws = RazeWebSocket.getInstance();
    const offTrade = ws.on("wallet_trade", (msg) => {
      const t = msg.trade as { tokenMint?: string } | undefined;
      if (t && addressKey(t.tokenMint ?? "") === mine) soon(msg.wallet);
    });
    const offBalance = ws.on("wallet_balance", (msg) => {
      const row = msg.row as { token?: string } | undefined;
      if (msg.kind === "balance" && addressKey(row?.token ?? "") === mine) soon(msg.wallet);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      offTrade();
      offBalance();
    };
  }, [mint, all, chainId]);

  return data;
}
