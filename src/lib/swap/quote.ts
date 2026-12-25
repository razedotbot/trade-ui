/**
 * The Solana router's quote (Jupiter-shaped: amounts as decimal strings, a
 * `routePlan`) and the view the UI renders from it. Pure: the tests import it
 * directly (`src/lib/swap/swap.test.ts`), so only type imports here.
 */
import type { SwapPlan } from "./plan";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** The router's `SwapInfo` (one hop). */
interface SwapInfo {
  ammKey: string;
  label: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  walkSteps?: number;
}

export interface RoutePlanStep {
  swapInfo: SwapInfo;
  percent?: number;
  bps?: number;
}

/** The router's `GET /quote` answer, kept verbatim: it goes back unchanged as
 *  `quoteResponse` when the swap is built. */
export interface RouterQuote {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: "ExactIn" | "ExactOut";
  slippageBps: number;
  priceImpactPct: string;
  /** what the router wants accepted by name before it builds the quote */
  flags?: string[];
  routePlan: RoutePlanStep[];
  contextSlot?: number;
  timeTaken?: number;
  quoteId?: string;
  /** Trade UI's server keeps every quote it hands out; a swap names it by this. */
  quoteToken?: string;
  [extra: string]: unknown;
}

/** Error envelope of the router and of the `/api/swap/*` routes. */
export interface ErrorBody {
  error?: string;
  reason?: string;
  reasons?: readonly string[];
  /** what a trade over a limit would lose, in basis points */
  measure?: number;
}

/** A routable venue: the router's `dex` label, also what `excludeDexes` takes. */
export interface VenueInfo {
  dex: string;
  /** the router's price oracle: `red` venues are held out of every route */
  verdict?: string | null;
}

/** The unsigned swap transaction for one wallet, built from exactly one quote
 *  (`POST /api/swap/build` → router `/swap-instructions`, serialized). */
interface RouteHop {
  dex: string;
  pool: string;
  inputMint: string;
  outputMint: string;
  inAmount: bigint;
  outAmount: bigint;
}

/** One route of the quote. A split quote has up to four, one after the other. */
export interface RouteLeg {
  /** share of the input in basis points (10000 for a single route) */
  bps: number;
  inAmount: bigint;
  outAmount: bigint;
  hops: RouteHop[];
}

export interface QuoteView {
  /** the router's answer, verbatim: what the swap build pins */
  raw: RouterQuote;
  inputMint: string;
  outputMint: string;
  swapMode: "ExactIn" | "ExactOut";
  inAmount: bigint;
  outAmount: bigint;
  /** ExactIn: the least that arrives; ExactOut: the most that is spent */
  threshold: bigint;
  priceImpactBps: number;
  /** it loses more than 10% to its price impact: the trader is asked first */
  flagged: boolean;
  legs: RouteLeg[];
  slot: number;
  /** seconds the router spent */
  timeTaken: number;
  quoteId: string | null;
}

const big = (s: string | undefined): bigint => {
  try {
    return BigInt(s ?? "0");
  } catch {
    return 0n;
  }
};

/** Cut `routePlan` into routes: a route ends at the first step whose output is
 *  the quote's output mint (the router's documented rule for splits). */
export function splitLegs(q: RouterQuote): RouteLeg[] {
  const legs: RouteLeg[] = [];
  let cur: RouteLeg | null = null;
  for (const step of q.routePlan ?? []) {
    const s = step.swapInfo;
    if (!s) continue;
    if (!cur) {
      cur = {
        bps: step.bps ?? (step.percent ?? 100) * 100,
        inAmount: big(s.inAmount),
        outAmount: 0n,
        hops: [],
      };
    }
    cur.hops.push({
      dex: s.label,
      pool: s.ammKey,
      inputMint: s.inputMint,
      outputMint: s.outputMint,
      inAmount: big(s.inAmount),
      outAmount: big(s.outAmount),
    });
    if (s.outputMint === q.outputMint) {
      cur.outAmount = big(s.outAmount);
      legs.push(cur);
      cur = null;
    }
  }
  if (cur) {
    // A plan that never reaches the output mint: show what there is.
    cur.outAmount = cur.hops[cur.hops.length - 1]?.outAmount ?? 0n;
    legs.push(cur);
  }
  return legs;
}

export function toQuoteView(q: RouterQuote): QuoteView {
  const impact = Number(q.priceImpactPct);
  return {
    raw: q,
    inputMint: q.inputMint,
    outputMint: q.outputMint,
    swapMode: q.swapMode === "ExactOut" ? "ExactOut" : "ExactIn",
    inAmount: big(q.inAmount),
    outAmount: big(q.outAmount),
    threshold: big(q.otherAmountThreshold),
    priceImpactBps: Number.isFinite(impact) ? Math.round(impact * 10_000) : 0,
    flagged: Array.isArray(q.flags) && q.flags.includes("impact_over_limit"),
    legs: splitLegs(q),
    slot: Number(q.contextSlot) || 0,
    timeTaken: Number(q.timeTaken) || 0,
    quoteId: typeof q.quoteId === "string" ? q.quoteId : null,
  };
}

/** How much more than the accepted loss another wallet's trade may lose. */
const SAME_LOSS_BPS = 500;

/** Asks the trader about a flagged quote before it is sent. One of these
 *  serves a whole trade: from several wallets the answer holds for the others,
 *  unless one of them loses far more. */
export function askAboutLoss(ask: (question: string) => boolean): (q: QuoteView) => boolean {
  let last: { bps: number; yes: boolean } | null = null;
  return ({ flagged, priceImpactBps: bps }) => {
    if (!flagged) return true;
    if (!last || (last.yes && bps > last.bps + SAME_LOSS_BPS)) {
      last = {
        bps,
        yes: ask(`This trade loses ${(bps / 100).toFixed(1)}% to its price impact: the pool is small for this amount.\n\nTrade anyway?`),
      };
    }
    return last.yes;
  };
}

/** Whether `q` answers `req`. After a change the last quote stays on screen
 *  until the next one lands, and a swap gets the slippage and the venues of the
 *  quote it trades, not the ones chosen since. */
export function answersRequest(
  q: RouterQuote,
  req: SwapPlan & { slippageBps: number; excludeDexes?: readonly string[] },
): boolean {
  return q.inputMint === req.inputMint
    && q.outputMint === req.outputMint
    && q.swapMode === req.swapMode
    && big(req.swapMode === "ExactOut" ? q.outAmount : q.inAmount) === req.amount
    && q.slippageBps === req.slippageBps
    && !q.routePlan.some((s) => req.excludeDexes?.includes(s.swapInfo.label));
}

/** "Meteora DLMM" or "PumpSwap → Raydium CLMM". */
export function legLabel(leg: RouteLeg): string {
  return leg.hops.map((h) => h.dex).join(" → ") || "—";
}

/** The "via" line: the split composition ("40% SolFi V2 + 60% Raydium CLMM")
 *  or the single route's venues. */
export function viaLabel(v: QuoteView): string {
  if (v.legs.length >= 2) {
    return v.legs.map((l) => `${Math.round(l.bps / 100)}% ${legLabel(l)}`).join(" + ");
  }
  return v.legs[0] ? legLabel(v.legs[0]) : "—";
}

type QuoteFailure =
  /** no route for this pair under these filters: render "No route" */
  | { kind: "noroute"; message: string }
  /** the transport or the router's state, not the pair: keep the last quote */
  | { kind: "transient"; message: string }
  /** the request itself is wrong */
  | { kind: "bad"; message: string };

const DECLINE_TEXT: Record<string, string> = {
  no_route: "No route",
  low_liquidity: "Only dust pools",
  no_depth: "Not enough liquidity for this amount",
  work_spent: "No route for this amount: try a smaller one",
  transfer_guard: "Token transfers are restricted",
  unbuildable: "No buildable route",
};

/** Classify a failed quote (router status + `{error, reason}`). */
export function classifyQuoteError(status: number, body: ErrorBody): QuoteFailure {
  const reason = body.reason ?? "";
  const share = body.measure ? `${Math.round(body.measure / 100)}%` : "too much";
  if (status === 404) return { kind: "noroute", message: DECLINE_TEXT[reason] ?? "No route" };
  if (status === 422) {
    // A pool of the pair, or a token new to the router, is being read.
    if (reason === "stale" || reason === "cold_unresolved") return { kind: "transient", message: "Reading its pools, retrying…" };
    if (reason === "impact_over_limit") return { kind: "noroute", message: `This trade would lose ${share} to its price impact` };
    if (reason === "fee_over_limit") return { kind: "noroute", message: `The only pools keep ${share} in fees` };
    return {
      kind: "noroute",
      message: DECLINE_TEXT[reason] ?? `No route (${reason || "declined"})`,
    };
  }
  if (status === 400) {
    if (reason === "zero_amount") return { kind: "bad", message: "Amount too small" };
    return { kind: "bad", message: reason || body.error || "Bad request" };
  }
  if (status === 429) return { kind: "transient", message: "Rate limited, slowing down…" };
  if (status === 503) return { kind: "transient", message: "Router warming up, retrying…" };
  return { kind: "transient", message: "Router unreachable, retrying…" };
}

// The swap program's own errors (`ProgramError::Custom(SWAP_ERROR + n)`): the
// floor or cap the quote set was missed, by the whole swap or by one step of
// its route (32 numbers for its rate, 32 for its impact), or the quote's
// deadline passed before the transaction landed.
const SWAP_ERROR = 0x5357_0000;
const DEADLINE_EXPIRED = 6;
const CLAIM_BELOW_FLOOR = 14;
const CLAIM_ABOVE_CAP = 15;
const STEP_FIRST = 6300;
const STEP_LAST = 6363;

/** What went wrong, in words the trader can act on. */
export function swapErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const custom = /"Custom":(\d+)/.exec(raw);
  const code = custom ? Number(custom[1]) - SWAP_ERROR : 0;
  if (/reject|denied|cancel/i.test(raw)) return "Rejected in wallet";
  if (code === CLAIM_BELOW_FLOOR || code === CLAIM_ABOVE_CAP || (code >= STEP_FIRST && code <= STEP_LAST)) {
    return "Price moved past your slippage: try again or raise it";
  }
  if (code === DEADLINE_EXPIRED) return "The quote expired before the transaction landed: try again";
  if (/AccountNotFound|no record of a prior credit/i.test(raw)) return "This wallet has no SOL yet: fund it to trade";
  if (/InsufficientFunds|insufficient (funds|lamports)|"Custom":1\}/i.test(raw)) return "Not enough balance for this trade and its fees";
  if (/BlockhashNotFound|block height exceeded/i.test(raw)) return "The transaction expired before it landed: try again";
  return raw;
}

/** A mint's decimals: a trade reads them from the chain; the demo has no RPC
 *  and trades nothing, so it takes the ones the API gives with the token. */
export async function readDecimals(
  demo: boolean,
  from: { chain: () => Promise<unknown>; api: () => Promise<unknown> },
): Promise<number> {
  const d = await (demo ? from.api() : from.chain());
  if (typeof d !== "number") throw new Error("not a token mint");
  return d;
}

/** Raw base units → UI number (lossy only beyond ~15 significant digits). */
export function toUi(raw: bigint, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}

/** UI decimal string → raw base units, exact (no float rounding). Null when the
 *  text is not a positive amount. Digits past `decimals` are truncated. */
export function toRaw(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const [int, frac = ""] = t.split(".");
  const raw = BigInt((int || "0") + frac.slice(0, decimals).padEnd(decimals, "0"));
  return raw > 0n ? raw : null;
}

/** A JS number (a preset, a stored amount) → raw units, through its decimal
 *  text so 0.1 SOL is exactly 100,000,000 lamports. */
export function numberToRaw(n: number, decimals: number): bigint | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  return toRaw(n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 }), decimals);
}
