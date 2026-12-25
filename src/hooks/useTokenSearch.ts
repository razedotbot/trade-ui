"use client";
import { useEffect, useState } from "react";
import { friendlyFetchError } from "../api/chainError";
import { fetchSearch } from "../api/client";
import type { TokenEvent } from "../types";

/** The search asks when the typing pauses this long, not at every letter. */
const PAUSE_MS = 250;
const NONE: TokenEvent[] = [];

/**
 * The API's `/search` for a text being typed. `tokens` keeps the last answer
 * on screen while the next one loads; `settled` says it answers the text as it
 * is now, so a key press never opens a row found for an older one.
 */
export function useTokenSearch(text: string): { tokens: TokenEvent[]; error: string | null; settled: boolean } {
  const q = text.trim();
  const [answer, setAnswer] = useState<{ q: string; tokens: TokenEvent[]; error: string | null }>({ q: "", tokens: NONE, error: null });

  useEffect(() => {
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchSearch(q).then(
        (tokens) => { if (!cancelled) setAnswer({ q, tokens, error: null }); },
        (e) => { if (!cancelled) setAnswer({ q, tokens: NONE, error: friendlyFetchError(e) }); },
      );
    }, PAUSE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q]);

  const settled = answer.q === q;
  return { tokens: q ? answer.tokens : NONE, error: settled ? answer.error : null, settled };
}
