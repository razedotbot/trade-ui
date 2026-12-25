import { CHAIN_CHANGED_EVENT, getActiveChain } from "../lib/chains";
import type { TokenEvent } from "../types";
import { fetchTokens } from "./client";

/**
 * A token's name, symbol and logo for a row that lacks one of them (a holding
 * without a logo). The rows of a list ask within the same moment, so they
 * share one `/tokens` batch; each token is read once.
 */
const asked = new Map<string, Promise<TokenEvent | null>>();
let batch: { mints: string[]; read: Promise<Record<string, TokenEvent>> } | null = null;

/** Rows mounted together ask within this long of each other. */
const GATHER_MS = 50;

export function fetchTokenIdentity(mint: string): Promise<TokenEvent | null> {
  const before = asked.get(mint);
  if (before) return before;
  if (!batch) {
    const mints: string[] = [];
    const read = new Promise((resolve) => setTimeout(resolve, GATHER_MS)).then(() => {
      batch = null;
      return fetchTokens(getActiveChain(), mints);
    });
    batch = { mints, read };
  }
  batch.mints.push(mint);
  const answer = batch.read.then(
    (tokens) => tokens[mint] ?? null,
    () => {
      asked.delete(mint); // a failed read is asked again by the next row
      return null;
    },
  );
  asked.set(mint, answer);
  return answer;
}

// One 0x address can be a different token on another EVM chain.
if (typeof window !== "undefined") window.addEventListener(CHAIN_CHANGED_EVENT, () => asked.clear());
