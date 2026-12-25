"use client";
import { useEffect } from "react";
import { fetchTokenIdentity } from "../api/metadata";
import type { TokenEvent } from "../types";

const SETTLE_MS = 2_000;

/**
 * The name, symbol and logo of the rows a board sent without them (the logo of
 * a new launch often lands a moment later). Asked once per token, in one batch
 * for the rows in view, when those have stood still for SETTLE_MS.
 */
export function useMissingIdentity(
  rows: TokenEvent[],
  setRows: React.Dispatch<React.SetStateAction<TokenEvent[]>>,
): void {
  const lacking = rows.filter((t) => !t.name || !t.symbol || !t.image).map((t) => t.mint_address).join(",");

  useEffect(() => {
    if (!lacking) return;
    const timer = setTimeout(async () => {
      const read = await Promise.all(lacking.split(",").map(fetchTokenIdentity));
      const found = new Map(read.flatMap((t) => (t ? [[t.mint_address, t] as const] : [])));
      if (found.size) setRows((prev) => prev.map((t) => fill(t, found.get(t.mint_address))));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [lacking, setRows]);
}

/** The row itself when the read adds nothing, so it does not render again. */
function fill(t: TokenEvent, read: TokenEvent | undefined): TokenEvent {
  if (!read) return t;
  const patch: Partial<TokenEvent> = {};
  if (!t.name && read.name) patch.name = read.name;
  if (!t.symbol && read.symbol) patch.symbol = read.symbol;
  if (!t.image && read.image) patch.image = read.image;
  return Object.keys(patch).length ? { ...t, ...patch } : t;
}
