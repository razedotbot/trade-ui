"use client";
// Ticker-bar preferences, shared by the footer toggle and the bar itself.
import { localStore, useLocalStore } from "../lib/localStore";

export type TickerSource = "watchlist" | "positions" | "recent";
const SOURCES: readonly TickerSource[] = ["watchlist", "positions", "recent"];
export type TickerSortField = "price" | "name" | "added";
const SORT_FIELDS: readonly TickerSortField[] = ["price", "name", "added"];
type TickerSortDir = "asc" | "desc";
export type TickerNativeCurrency = "sol" | "usd";

interface TickerPrefs {
  enabled: boolean;
  source: TickerSource;
  // Watchlist sort
  sortField: TickerSortField;
  sortDir: TickerSortDir;
  // Positions
  showMcaps: boolean;
  showHidden: boolean;
  nativeCurrency: TickerNativeCurrency;
}

const DEFAULTS: TickerPrefs = {
  enabled: false,
  source: "watchlist",
  sortField: "added",
  sortDir: "desc",
  showMcaps: true,
  showHidden: true,
  nativeCurrency: "usd",
};

const store = localStore<TickerPrefs>(
  "trade.tickerBar.v1",
  (raw) => {
    const prefs = { ...DEFAULTS, ...(raw as Partial<TickerPrefs>) };
    // A source this build no longer has falls back to the default.
    if (!SOURCES.includes(prefs.source)) prefs.source = DEFAULTS.source;
    if (!SORT_FIELDS.includes(prefs.sortField)) prefs.sortField = DEFAULTS.sortField;
    return prefs;
  },
  DEFAULTS,
);

const update = (patch: Partial<TickerPrefs>) => store.update((prev) => ({ ...prev, ...patch }));

const SETTERS = {
  setEnabled: (v: boolean) => update({ enabled: v }),
  toggleEnabled: () => update({ enabled: !store.get().enabled }),
  setSource: (s: TickerSource) => update({ source: s }),
  setSortField: (s: TickerSortField) => update({ sortField: s }),
  setSortDir: (d: TickerSortDir) => update({ sortDir: d }),
  setShowMcaps: (v: boolean) => update({ showMcaps: v }),
  setShowHidden: (v: boolean) => update({ showHidden: v }),
  setNativeCurrency: (c: TickerNativeCurrency) => update({ nativeCurrency: c }),
};

export function useTickerBar() {
  return { ...useLocalStore(store, DEFAULTS), ...SETTERS };
}
