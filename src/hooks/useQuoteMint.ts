"use client";
import { useUserPreference } from "./useUserPreference";
import { PREF_KEYS } from "../components/TradingPanel/presets";
import { findQuoteMint, defaultQuoteMint, type QuoteMint } from "../lib/quoteMints";

/** The quote asset picked in Settings or the top bar, for every trade: what a
 *  buy pays with and a sell receives. With a setter that takes its label. */
export function useQuoteMint(): readonly [QuoteMint, (label: string) => void] {
  const [label, setLabel] = useUserPreference<string>(PREF_KEYS.quote, defaultQuoteMint().label);
  return [findQuoteMint(label), setLabel] as const;
}
