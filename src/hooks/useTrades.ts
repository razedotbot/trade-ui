"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchTrades } from "../api/client";
import { RazeWebSocket } from "../api/websocket";
import { friendlyFetchError } from "../api/chainError";
import { addLiveTrade, applyTradeTags, dropRetracted, mergeTradeBatch, pageReads, type TradeTagsRow } from "../lib/trades";
import type { Trade } from "../types";

const PAGE = 50;
const CAP  = 500; // soft cap so infinite scroll can't balloon memory
// After a failed page, scroll-loading waits this long (the API's Retry-After
// on a 503), so a sentinel left in view can't retry in a tight loop.
const MORE_RETRY_MS = 2000;

export type TradeTimeRange = { fromMs?: number | null; toMs?: number | null };

function timeRangeActive(range?: TradeTimeRange | null): boolean {
  return (
    (range?.fromMs != null && isFinite(range.fromMs)) ||
    (range?.toMs != null && isFinite(range.toMs))
  );
}

/** `incoming` merged into the list: newest first, the newest CAP kept. */
const merged = (list: Trade[], incoming: Trade[]): Trade[] =>
  mergeTradeBatch(list, incoming).sort((a, b) => b.timestamp - a.timestamp).slice(0, CAP);

/** A token's trades, newest first (`signer`: one wallet's; `timeRange`: a
 *  window), paged by `loadMore` and live when neither filter is on. While
 *  `held`, live trades wait aside: only older pages are added. */
export function useTrades(
  mint: string | null,
  signer?: string | null,
  timeRange?: TradeTimeRange | null,
  held = false,
) {
  const [trades, setTrades] = useState<Trade[]>([]);
  const heldRef = useRef(held);
  const waiting = useRef<Trade[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [morePaused, setMorePaused] = useState(false);
  const pauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cursorRef = useRef<string | null>(null);
  // Counts the first pages asked: an answer (first page or next) that lands
  // after the wallet or the range changed belongs to another list.
  const genRef = useRef(0);
  const [pages] = useState(pageReads);
  const prevMint = useRef<string | null>(null);
  const timeFilterActive = timeRangeActive(timeRange);

  const clearPause = useCallback(() => {
    if (pauseTimer.current) clearTimeout(pauseTimer.current);
    pauseTimer.current = null;
    setMorePaused(false);
  }, []);
  useEffect(() => clearPause, [clearPause]);

  useEffect(() => {
    heldRef.current = held;
    if (held || !waiting.current.length) return;
    const arrived = waiting.current;
    waiting.current = [];
    setTrades((prev) => merged(prev, arrived));
  }, [held]);

  // First page, again when a filter changes.
  useEffect(() => {
    const gen = ++genRef.current;
    waiting.current = [];
    clearPause();
    setLoadingMore(false);
    if (!mint) {
      setTrades([]);
      setLoading(false);
      setHasMore(false);
      setError(null);
      cursorRef.current = null;
      return;
    }
    setLoading(true);
    setTrades([]);
    setHasMore(false);
    setError(null);
    cursorRef.current = null;

    pages.read(() => fetchTrades(mint, { limit: PAGE, wallet: signer, timeRange }))
      .then((res) => {
        if (gen !== genRef.current) return;
        setTrades((prev) => merged(prev, res.data));
        cursorRef.current = res.nextCursor;
        setHasMore(!!res.nextCursor);
      })
      .catch((e) => { if (gen === genRef.current) setError(friendlyFetchError(e)); })
      .finally(() => { if (gen === genRef.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mint, signer, timeRange?.fromMs, timeRange?.toMs, clearPause, pages]);

  // The next page, older.
  const loadMore = useCallback(async () => {
    if (!mint || loadingMore || morePaused || !hasMore || !cursorRef.current) return;
    const gen = genRef.current;
    setLoadingMore(true);
    try {
      // A cursor carries its time range.
      const res = await pages.read(() => fetchTrades(mint, { limit: PAGE, wallet: signer, cursor: cursorRef.current }));
      if (gen !== genRef.current) return;
      // The page is the authority for the transactions it names (overlap at
      // the page boundary included).
      setTrades((prev) => merged(prev, res.data));
      cursorRef.current = res.nextCursor;
      setHasMore(!!res.nextCursor);
      setError(null);
    } catch (e) {
      if (gen !== genRef.current) return;
      // The cursor is kept: the retry asks for the same page.
      setError(friendlyFetchError(e));
      setMorePaused(true);
      if (pauseTimer.current) clearTimeout(pauseTimer.current);
      pauseTimer.current = setTimeout(() => {
        pauseTimer.current = null;
        setMorePaused(false);
      }, MORE_RETRY_MS);
    } finally {
      if (gen === genRef.current) setLoadingMore(false);
    }
  }, [mint, signer, loadingMore, morePaused, hasMore, pages]);

  // Live updates, except under a wallet or time filter (historical drill-down).
  useEffect(() => {
    if (!mint || signer || timeFilterActive) return;

    const ws = RazeWebSocket.getInstance();
    ws.connect();

    if (prevMint.current && prevMint.current !== mint) {
      ws.unsubscribeToken(prevMint.current, ["trades"], { sse: true });
    }
    prevMint.current = mint;
    // The token being viewed: keep it streaming over SSE if the socket is down.
    ws.subscribeToken(mint, ["trades"], { sse: true });

    const add = (change: (list: Trade[]) => Trade[]) => {
      if (heldRef.current) waiting.current = change(waiting.current);
      else setTrades(change);
    };
    const amend = (change: (list: Trade[]) => Trade[]) => {
      waiting.current = change(waiting.current);
      setTrades(change);
    };

    // websocket.ts dispatches the mapped Trade with its event fields.
    function handleTrade(msg: Record<string, unknown>) {
      const { type: _type, mint: _mint, wallet: _wallet, ...rest } = msg;
      const trade = rest as unknown as Trade;
      if (trade.tokenMint !== mint) return;
      add((prev) => {
        const next = addLiveTrade(prev, trade);
        return next === prev ? prev : next.slice(0, CAP);
      });
    }

    // Sent on every (re)subscribe: after a reconnect it fills the gap.
    function handleSnapshot(msg: Record<string, unknown>) {
      if (msg.tokenMint !== mint || !Array.isArray(msg.trades)) return;
      const incoming = msg.trades as Trade[];
      if (!incoming.length) return;
      add((prev) => merged(prev, incoming));
    }

    // Rows of a slot whose fork was lost go; the copy from the slot where
    // the transaction landed, if any, comes as a new trade.
    function handleRetract(msg: Record<string, unknown>) {
      if (msg.tokenMint !== mint || !Array.isArray(msg.rows)) return;
      const gone = msg.rows as { id: string }[];
      amend((prev) => dropRetracted(prev, gone));
    }

    // What the API learnt after it sent the rows: late flags, a maker's tags, who signed.
    function handleTags(msg: Record<string, unknown>) {
      if (msg.tokenMint !== mint || !Array.isArray(msg.rows)) return;
      const rows = msg.rows as TradeTagsRow[];
      pages.learn(rows);
      amend((prev) => applyTradeTags(prev, rows));
    }

    const unsub1 = ws.on("trade",          handleTrade);
    const unsub2 = ws.on("trade_snapshot", handleSnapshot);
    const unsub4 = ws.on("trade_retract",  handleRetract);
    const unsub5 = ws.on("trade_tags",     handleTags);

    return () => {
      unsub1();
      unsub2();
      unsub4();
      unsub5();
      ws.unsubscribeToken(mint, ["trades"], { sse: true });
      prevMint.current = null;
    };
  }, [mint, signer, timeFilterActive, pages]);

  // At the cap an older page would be cut as it lands: nothing more to ask.
  return { trades, loading, loadingMore, hasMore: hasMore && trades.length < CAP, morePaused, error, loadMore };
}
