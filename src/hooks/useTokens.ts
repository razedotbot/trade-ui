"use client";
import { useEffect, useState } from "react";
import { fetchTokens } from "../api/client";
import { useChain } from "../contexts/ChainContext";
import type { TokenEvent } from "../types";

/**
 * What the API says now of a list of tokens known by their addresses: one
 * `/tokens` batch, read again when the list changes. The last rows stay while
 * the next ones load; `settled` says they answer the list as it is now.
 */
export function useTokens(mints: string[]): { rows: Record<string, TokenEvent>; settled: boolean } {
  const { chainId } = useChain();
  const [read, setRead] = useState<{ key: string; rows: Record<string, TokenEvent> }>({ key: "", rows: {} });
  const list = mints.join(",");
  const key = list && `${chainId}:${list}`;

  useEffect(() => {
    if (!list) return;
    let cancelled = false;
    fetchTokens(chainId, list.split(",")).then(
      (rows) => { if (!cancelled) setRead({ key, rows }); },
      () => { /* the list shows what it knows */ },
    );
    return () => { cancelled = true; };
  }, [chainId, list, key]);

  return { rows: read.rows, settled: read.key === key };
}
