"use client";
import { useEffect, useRef, useState } from "react";
import { RazeWebSocket } from "../api/websocket";
import { friendlyFetchError } from "../api/chainError";

/**
 * A list the API keeps per token (its holders, its top traders): one REST
 * read primes it, then the token's `channel` replaces it whenever the API's
 * list changes. A list from the channel is newer than a REST answer still in
 * flight, which is then dropped.
 */
export function useLiveTokenList<Row>(
  mint: string | null,
  channel: "holders" | "traders",
  fetchRows: (mint: string) => Promise<Row[]>,
): { rows: Row[]; loading: boolean; error: string | null } {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const liveRef = useRef(false);

  useEffect(() => {
    liveRef.current = false;
    setRows([]);
    setError(null);
    if (!mint) {
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    fetchRows(mint)
      .then((list) => { if (!cancelled && !liveRef.current) setRows(list); })
      .catch((e) => { if (!cancelled) setError(friendlyFetchError(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });

    const ws = RazeWebSocket.getInstance();
    ws.connect();
    ws.subscribeToken(mint, [channel]);
    const off = ws.on(channel, (msg) => {
      if (msg.tokenMint !== mint || !Array.isArray(msg.rows)) return;
      liveRef.current = true;
      setRows(msg.rows as Row[]);
      setLoading(false);
    });
    return () => {
      cancelled = true;
      off();
      ws.unsubscribeToken(mint, [channel]);
    };
  }, [mint, channel, fetchRows]);

  return { rows, loading, error };
}
