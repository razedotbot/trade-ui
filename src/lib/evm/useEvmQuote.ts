"use client";
import { useEffect, useState } from "react";
import { ApiError, evmRoutes, type EvmQuote } from "../vault/client";
import { evmDecimals } from "./trade";
import type { ChainId } from "../chains";
import type { EvmToken } from "./plan";
import { pollQuotes } from "../swap/poll";

interface EvmQuoteState {
  status: "idle" | "connecting" | "live" | "error";
  quote: EvmQuote | null;
  /** the router found no route for the pair */
  noRoute: boolean;
  error: string | null;
  /** ms timestamp of the last quote applied */
  updatedAt: number;
}

const IDLE: EvmQuoteState = { status: "idle", quote: null, noRoute: false, error: null, updatedAt: 0 };

/** Between two quotes of the same question. The answer moves with the chain's
 *  blocks: Ethereum writes one every 12 s, the others several a second to one
 *  every 3 s. */
const pollMsOn = (chain: ChainId) => (chain === "eth" ? 6_000 : 2_000);

/** The EVM router's live quote: a fresh one every few seconds while the panel
 *  is in use, the first at once on any change (pollQuotes). */
export function useEvmQuote(params: {
  chain: ChainId;
  tokenIn: EvmToken | null;
  tokenOut: EvmToken | null;
  amountIn: bigint | null;
  slippageBps: number;
  paused?: boolean;
}): EvmQuoteState {
  const [state, setState] = useState<EvmQuoteState>(IDLE);
  const { chain, tokenIn, tokenOut, amountIn, slippageBps, paused } = params;

  useEffect(() => {
    if (!tokenIn || !tokenOut || !amountIn || amountIn <= 0n) {
      setState(IDLE);
      return;
    }
    setState((s) => ({ ...s, status: s.quote ? s.status : "connecting", noRoute: false, error: null }));
    if (paused) return;
    return pollQuotes(async (signal, stopped) => {
      try {
        const quote = await evmRoutes.quote(
          { chain, inputMint: tokenIn, outputMint: tokenOut, amount: amountIn.toString(), slippageBps },
          signal,
        );
        if (!stopped()) setState({ status: "live", quote, noRoute: false, error: null, updatedAt: Date.now() });
      } catch (e) {
        if (stopped()) return;
        if (e instanceof ApiError && e.code === "no_route") {
          setState({ status: "live", quote: null, noRoute: true, error: null, updatedAt: Date.now() });
        } else if (e instanceof ApiError && e.status === 400) {
          setState({ ...IDLE, error: e.message });
          return "refused";
        } else {
          const aborted = (e as Error)?.name === "AbortError";
          // Keep the last quote on screen: the transport failed, not the pair.
          setState((s) => ({ ...s, status: "error", error: aborted ? "Router timed out, retrying…" : (e as Error).message }));
        }
      }
    }, pollMsOn(chain));
  }, [chain, tokenIn, tokenOut, amountIn, slippageBps, paused]);

  return state;
}

/** A token's decimals on an EVM chain (null until read, or for no token). */
export function useEvmDecimals(chain: ChainId, token: EvmToken | null): number | null {
  const [d, setD] = useState<{ key: string; decimals: number } | null>(null);
  const key = token ? `${chain}:${token}` : "";
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    evmDecimals(chain, token)
      .then((decimals) => { if (!cancelled) setD({ key: `${chain}:${token}`, decimals }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [chain, token]);
  return token && d?.key === key ? d.decimals : null;
}
