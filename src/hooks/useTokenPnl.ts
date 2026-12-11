"use client";
import { useEffect, useMemo, useState } from "react";
import { fetchPositions } from "../api/client";
import { RazeWebSocket } from "../api/websocket";
import { useChain } from "../contexts/ChainContext";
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

/** Wait after a swap or balance change before reading again (several frames
 *  of one transaction make one read). */
const REREAD_MS = 1_500;

const sum = (xs: Array<number | null>): number | null =>
  xs.some((x) => x != null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null;

/** Per-token PnL on the trading panel: one `/tokens/{chain}/{token}/positions`
 *  read for every wallet of the vault on this chain (not only the active
 *  ones), read again when the wallet channel reports a swap or a balance
 *  change of this token. */
export function useTokenPnl(mint: string): TokenPnlData {
  const { chainId } = useChain();
  const { wallets } = useUserWallets();
  const addresses = useMemo(() => wallets.map((w) => w.pubkey), [wallets]);
  const key = addresses.join(",");
  const [data, setData] = useState<TokenPnlData>({ bought: null, sold: null, holding: null, pnl: null, loading: false });

  useEffect(() => {
    if (!mint || addresses.length === 0) {
      setData({ bought: null, sold: null, holding: null, pnl: null, loading: false });
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () => {
      fetchPositions(mint, addresses, chainId)
        .then((rows) => {
          if (cancelled) return;
          setData({
            bought: sum(rows.map((r) => r.boughtUsd)),
            sold: sum(rows.map((r) => r.soldUsd)),
            holding: sum(rows.map((r) => r.valueUsd)),
            pnl: sum(rows.map((r) => r.totalPnlUsd)),
            loading: false,
          });
        })
        .catch(() => { if (!cancelled) setData((d) => ({ ...d, loading: false })); });
    };
    setData((d) => ({ ...d, loading: true }));
    read();

    const mine = mint.toLowerCase();
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(read, REREAD_MS);
    };
    // The wallet channel (held by the wallets provider): a swap or a balance
    // change of this token in one of the vault's wallets.
    const ws = RazeWebSocket.getInstance();
    const offTrade = ws.on("wallet_trade", (msg) => {
      const t = msg.trade as { tokenMint?: string } | undefined;
      if (t && String(t.tokenMint ?? "").toLowerCase() === mine) soon();
    });
    const offBalance = ws.on("wallet_balance", (msg) => {
      const row = msg.row as { token?: string } | undefined;
      if (msg.kind === "balance" && String(row?.token ?? "").toLowerCase() === mine) soon();
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      offTrade();
      offBalance();
    };
    // `key` stands for the address list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mint, key, chainId]);

  return data;
}
