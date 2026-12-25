import { CHAIN_CHANGED_EVENT, getActiveChain, type ChainId } from "../lib/chains";
import { apiGet, imageSrc } from "./razeApi";
import {
  apiCandle,
  apiHolderToHolder,
  apiHolderToTrader,
  apiTokenToEvent,
  apiTradeToTrade,
  asRecord,
  msToIso,
  num,
  usdToNative,
  type Rec,
} from "./mappers";
import { nativeUsd, nativeUsdSync } from "./native";
import type {
  TokenEvent,
  TokenHolding,
  Trade,
  Holder,
  TopTrader,
  WalletStats,
  WalletPnlHistoryPoint,
} from "../types";


function chain(): ChainId {
  return getActiveChain();
}

function tokenPath(address: string, suffix = "", c: string = chain()): string {
  return `/tokens/${c}/${encodeURIComponent(address)}${suffix}`;
}

function walletPath(address: string, suffix = "", c: string = chain()): string {
  return `/wallets/${c}/${encodeURIComponent(address)}${suffix}`;
}

// ── shared GET: one request per (chain, path, params) in flight, and a short
// memory so the several hooks that read the same token on one page (header,
// strip, tables, chart) share a single upstream call.

type CacheEntry = { ts: number; value: unknown };
const responseCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function clearRazeResponseCache(): void {
  responseCache.clear();
  inFlight.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener(CHAIN_CHANGED_EVENT, clearRazeResponseCache);
}

type Params = Record<string, string | number | boolean | undefined | null>;

function cacheKey(path: string, params: Params): string {
  const ordered = Object.keys(params)
    .filter((k) => params[k] != null && params[k] !== "")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return `${path}?${ordered}`;
}

async function get<T>(
  path: string,
  params: Params = {},
  ttlMs = 2_000,
): Promise<{ data: T; nextCursor: string | null; native?: unknown }> {
  const key = cacheKey(path, params);
  const hit = responseCache.get(key);
  if (hit && Date.now() - hit.ts < ttlMs) return hit.value as { data: T; nextCursor: string | null; native?: unknown };
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<{ data: T; nextCursor: string | null; native?: unknown }>;
  const p = apiGet<T>(path, params).then(
    ({ data, nextCursor, native }) => {
      const value = { data, nextCursor, native };
      responseCache.set(key, { ts: Date.now(), value });
      inFlight.delete(key);
      if (responseCache.size > 500) {
        const cutoff = Date.now() - 60_000;
        for (const [k, v] of responseCache) if (v.ts < cutoff) responseCache.delete(k);
      }
      return value;
    },
    (err) => { inFlight.delete(key); throw err; },
  );
  inFlight.set(key, p);
  return p;
}

/** `list` in slices of `size`: the most addresses a route takes in one call. */
function slices<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** One wallet's position in a token, as `/tokens/{chain}/{token}/positions`
 *  answers it: USD at the time of each swap, the holding at today's price;
 *  null where the API could not measure. */
export interface TokenPosition {
  wallet: string;
  valueUsd: number | null;
  boughtUsd: number | null;
  soldUsd: number | null;
  totalPnlUsd: number | null;
  buys: number | null;
  sells: number | null;
}

/** The positions of these wallets in `mint`, one call per 10 wallets. `ttlMs`:
 *  how old an answer already read may be. */
export async function fetchPositions(mint: string, wallets: string[], c: string = chain(), ttlMs = 0): Promise<TokenPosition[]> {
  const pages = await Promise.all(slices(wallets, 10).map((page) =>
    get<unknown>(tokenPath(mint, "/positions", c), { wallets: page.join(",") }, ttlMs)));
  return pages.flatMap(({ data }) => rows(data)).map((r) => ({
    wallet: String(r.wallet ?? ""),
    valueUsd: num(r.valueUsd) ?? null,
    boughtUsd: num(r.boughtUsd) ?? null,
    soldUsd: num(r.soldUsd) ?? null,
    totalPnlUsd: num(r.totalPnlUsd) ?? null,
    buys: num(r.buys) ?? null,
    sells: num(r.sells) ?? null,
  }));
}

function rows(data: unknown): Rec[] {
  return Array.isArray(data) ? data.map((r) => asRecord(r) ?? {}) : [];
}

async function fetchTokenRaw(mint: string, c: string = chain()): Promise<Rec> {
  const { data } = await get<Rec>(tokenPath(mint, "", c), {}, 5_000);
  return data;
}

/**
 * Tokens by address, one `/tokens?ids=` read per 50, keyed by the address
 * asked for (EVM rows answer in lowercase). A token the API does not know is
 * absent.
 */
export async function fetchTokens(c: string, addresses: string[]): Promise<Record<string, TokenEvent>> {
  const native = await nativeUsd(c).catch(() => 0);
  const out: Record<string, TokenEvent> = {};
  await Promise.all(slices([...new Set(addresses.filter(Boolean))], 50).map(async (page) => {
    const { data } = await get<unknown>("/tokens", { ids: page.map((a) => `${c}:${a}`).join(",") }, 10_000);
    for (const row of rows(data)) {
      const t = apiTokenToEvent(row, native);
      const asked = page.find((a) => a.toLowerCase() === t.mint_address.toLowerCase());
      if (asked) out[asked] = t;
    }
  }));
  return out;
}

/** A whole board; the columns filter it themselves (hooks/useLaunchpadBoard). */
async function listBoard(board: "new" | "graduating" | "graduated", limit: number): Promise<{ data: TokenEvent[] }> {
  const c = chain();
  const native = await nativeUsd(c).catch(() => 0);
  const { data } = await get<unknown>(`/launchpad/${board}`, { chain: c, limit }, 1_000);
  return { data: rows(data).map((r) => apiTokenToEvent(r, native)).filter((t) => t.mint_address) };
}

export const fetchDeploys = (limit = 100) => listBoard("new", limit);
export const fetchMigrations = (limit = 100) => listBoard("graduated", limit);
export const fetchMigrating = (limit = 100) => listBoard("graduating", limit);

// ── trades ─────────────────────────────────────────────────────────────────

type TimeRange = { fromMs?: number | null; toMs?: number | null };

const finite = (v: number | null | undefined): number | undefined =>
  v != null && Number.isFinite(v) ? v : undefined;

/**
 * Newest first, paged by the API's `next`. A time range is the API's window
 * (`from` inclusive, `to` exclusive, Unix ms; the UI's `toMs` is inclusive):
 * its cursor stays in the window, and the page that reaches `from` has no
 * `next`. `wallet` keeps one wallet's trades. The API has no oldest-first
 * order.
 */
export const fetchTrades = async (
  mint: string,
  { limit = 50, cursor, timeRange, wallet }: {
    limit?: number;
    cursor?: string | null;
    timeRange?: TimeRange | null;
    wallet?: string | null;
  } = {},
) => {
  const c = chain();
  const to = finite(timeRange?.toMs);
  const { data, nextCursor } = await get<unknown>(tokenPath(mint, "/trades", c), {
    limit: Math.min(200, limit),
    cursor: cursor || undefined,
    wallet: wallet || undefined,
    // A cursor carries its window.
    from: cursor ? undefined : finite(timeRange?.fromMs),
    to: cursor || to == null ? undefined : to + 1,
  });
  const trades = rows(data).map((r) => apiTradeToTrade(r, mint));
  return { data: trades, nextCursor };
};

// ── holders / traders ──────────────────────────────────────────────────────

/** The 100 largest holders (the API has no next page), one row per wallet. */
export const fetchHolders = async (mint: string): Promise<Holder[]> => {
  const c = chain();
  const native = await nativeUsd(c).catch(() => 0);
  const { data } = await get<unknown>(tokenPath(mint, "/holders", c), { limit: 100 }, 5_000);
  return rows(data).map((h, i) => apiHolderToHolder(h, native, i + 1));
};

/** The 100 top traders by the API's PnL. */
export const fetchTopTraders = async (mint: string): Promise<TopTrader[]> => {
  const c = chain();
  const native = await nativeUsd(c).catch(() => 0);
  const { data } = await get<unknown>(tokenPath(mint, "/traders", c), { limit: 100 }, 5_000);
  return rows(data).slice(0, 100).map((r) => apiHolderToTrader(r, native));
};

// ── discovery ──────────────────────────────────────────────────────────────

/** Ranking windows of `/trending`, and what it can rank by. */
export type RankInterval = "1m" | "5m" | "1h" | "6h" | "24h";
export type RankSort = "trades" | "volume" | "marketCap" | "holders" | "priceChange" | "liquidity" | "age";

/** `/trending` over one window, ranked by `sort` (the Discover page). */
export async function fetchRanking(interval: RankInterval, sort: RankSort, limit = 100): Promise<TokenEvent[]> {
  const c = chain();
  const native = await nativeUsd(c).catch(() => 0);
  const { data } = await get<unknown>("/trending", { chain: c, limit, interval, sort }, 5_000);
  return rows(data).map((r) => apiTokenToEvent(r, native)).filter((t) => t.mint_address);
}

/** The 100 tokens a wallet created with the most recent activity (the screener). */
export async function fetchCreatedTokens(creator: string): Promise<TokenEvent[]> {
  const c = chain();
  const native = await nativeUsd(c).catch(() => 0);
  const { data } = await get<unknown>("/screener", { chain: c, creator, minLiquidity: 0, limit: 100 }, 30_000);
  return rows(data).map((r) => apiTokenToEvent(r, native)).filter((t) => t.mint_address);
}

/** The API's `/search`: a token by name, symbol or address, by a pool's
 *  address (a Uniswap V4 or PancakeSwap Infinity pool id too), or the tokens a
 *  wallet created, newest first. Rows of every chain, each priced in its own
 *  coin. */
export async function fetchSearch(q: string, limit = 20): Promise<TokenEvent[]> {
  await nativeUsd().catch(() => 0);
  const { data } = await get<unknown>("/search", { q, limit }, 5_000);
  return rows(data).map((r) => apiTokenToEvent(r, nativeUsdSync(String(r.chain)))).filter((t) => t.mint_address);
}

export const fetchTokenInfo = async (mint: string): Promise<TokenEvent> => {
  const c = chain();
  const [data, native] = await Promise.all([fetchTokenRaw(mint, c), nativeUsd(c).catch(() => 0)]);
  const token = apiTokenToEvent(data, native);
  if (!token.mint_address) token.mint_address = mint;
  return token;
};

/** The supply `/tokens` prices the market cap over; null when not known. */
export const fetchTokenSupply = async (mint: string, c: string = chain()) => {
  const data = await fetchTokenRaw(mint, c);
  const supply = num(data.circulatingSupply) ?? num(data.totalSupply) ?? null;
  return { supply, decimals: num(data.decimals) ?? null };
};

// ── wallets ────────────────────────────────────────────────────────────────

/** A wallet's `/holdings` as the API answers it: up to 100 tokens, the coin
 *  beside them. `ttlMs`: how old an answer already read may be. */
export const readHoldings = (address: string, c: string = chain(), ttlMs = 0) =>
  get<unknown>(walletPath(address, "/holdings", c), { limit: 100 }, ttlMs);

/** A wallet's tokens (identity, decimals, value, liquidity per row) and its
 *  coin. */
export const fetchWalletHoldings = async (address: string): Promise<{ holdings: TokenHolding[]; native: number | null }> => {
  const { data, native } = await readHoldings(address, chain(), 10_000);
  const holdings = rows(data).flatMap((r): TokenHolding[] => {
    const mint = typeof r.token === "string" ? r.token : "";
    if (!mint) return [];
    return [{
      mint,
      amount: num(r.amount) ?? 0,
      decimals: num(r.decimals) ?? 0,
      usdValue: num(r.valueUsd),
      liquidityUsd: num(r.liquidityUsd) ?? null,
      symbol: typeof r.symbol === "string" ? r.symbol : undefined,
      name: typeof r.name === "string" ? r.name : undefined,
      image: imageSrc(typeof r.image === "string" ? r.image : null),
    }];
  });
  return { holdings, native: num(asRecord(native)?.amount) ?? null };
};

export type WalletTradeRow = Trade & {
  tokenName?: string | null;
  tokenSymbol?: string | null;
  tokenImage?: string | null;
};

/** A wallet's swaps, newest first; pass the previous page's `nextCursor` as
 *  `cursor` for the next one. */
export const fetchWalletTrades = async (address: string, limit = 50, cursor?: string | null) => {
  const c = chain();
  const { data, nextCursor } = await get<unknown>(walletPath(address, "/trades", c), {
    limit: Math.min(100, limit),
    cursor: cursor || undefined,
  });
  return {
    data: rows(data).map((r): WalletTradeRow => ({
      ...apiTradeToTrade(r),
      signer: address,
      tokenName: typeof r.tokenName === "string" ? r.tokenName : null,
      tokenSymbol: typeof r.tokenSymbol === "string" ? r.tokenSymbol : null,
      tokenImage: imageSrc(typeof r.tokenImage === "string" ? r.tokenImage : null),
    })),
    nextCursor,
  };
};

/** A wallet's last 30 days; what the API did not measure is null (shown "—"). */
export const fetchWalletStats = async (address: string): Promise<WalletStats> => {
  const [{ data: s }, native] = await Promise.all([
    get<Rec>(walletPath(address), { period: "30d" }, 30_000),
    nativeUsd(chain()).catch(() => 0),
  ]);
  const trades = num(s.trades) ?? null;
  const volumeUsd = num(s.volumeUsd) ?? null;
  const volumeNative = usdToNative(volumeUsd, native) ?? null;
  return {
    trades,
    buys: num(s.buys) ?? null,
    sells: num(s.sells) ?? null,
    volumeUsd,
    volumeNative,
    avgTradeNative: trades && volumeNative != null ? volumeNative / trades : null,
    realizedPnlUsd: num(s.realizedPnlUsd) ?? null,
    realizedPnlNative: usdToNative(s.realizedPnlUsd, native) ?? null,
    realizedPnlPercent: num(s.realizedPnlPercent) ?? null,
    winRatePercent: num(s.winRatePercent) ?? null,
    tokensTraded: num(s.tokensTraded) ?? null,
    lastTradeAt: num(s.lastTradeAt) ?? null,
  };
};

/** The API's history: 30 days hourly, 365 days daily (a range starting
 *  further back is its 400). */
const PNL_HISTORY_DAYS = { "1h": 30, "1d": 365 } as const;

/** PnlPoint[] (oldest first) for the seconds window [from, to]: the API's
 *  window (`from`/`to` in ms), from the bucket that holds `from`, clamped to
 *  its history. */
async function fetchPnlPoints(address: string, from: number, to: number, resolution: "1h" | "1d"): Promise<Rec[]> {
  const nowMs = Date.now();
  const earliest = nowMs - PNL_HISTORY_DAYS[resolution] * 86_400_000 + 60_000;
  const toMs = to ? Math.min(to * 1000, nowMs) : nowMs;
  const fromMs = Math.min(Math.max(from * 1000, earliest), toMs);
  const { data } = await get<unknown>(
    walletPath(address, "/pnl"),
    { from: Math.floor(fromMs), to: Math.floor(toMs), resolution },
    30_000,
  );
  return rows(data);
}

/** A wallet's realized PnL per bucket over [from, to] (seconds), oldest
 *  first: the API's USD, and the native coin at today's price. */
export const fetchWalletPnlHistory = async (
  address: string,
  options: { from: number; to: number; resolution?: "1h" | "1d" },
): Promise<WalletPnlHistoryPoint[]> => {
  const native = await nativeUsd(chain()).catch(() => 0);
  const points = await fetchPnlPoints(address, options.from, options.to, options.resolution ?? "1d");
  return points.flatMap((p) => {
    const bucket = msToIso(p.time);
    if (!bucket) return [];
    const usd = num(p.realizedPnlUsd) ?? 0;
    return [{ bucket, realizedPnlUsd: usd, realizedPnlNative: usdToNative(usd, native) ?? 0 }];
  });
};

// ── candles ────────────────────────────────────────────────────────────────

export type OhlcTimeframe =
  | "1s" | "5s" | "15s" | "30s"
  | "1m" | "5m" | "15m" | "30m"
  | "1h" | "4h" | "12h" | "1d" | "1w";

export interface ApiCandle { time: number; open: number; high: number; low: number; close: number; volume: number }

/**
 * OHLCV from the API, oldest first. `to` pages back (pass the oldest `time`
 * you have). `unit`: `usd` = price, `marketCap` = market cap; `currency`:
 * `usd`, or `native` for the chain's coin at each candle's end (volume too).
 */
export const fetchCandles = async (
  mint: string,
  opts: {
    interval: OhlcTimeframe;
    limit?: number;
    from?: number;
    to?: number;
    unit?: "usd" | "marketCap";
    currency?: "usd" | "native";
  },
): Promise<ApiCandle[]> => {
  const { data } = await get<unknown>(tokenPath(mint, "/candles"), {
    interval: opts.interval,
    limit: Math.min(1000, opts.limit ?? 300),
    from: opts.from,
    to: opts.to,
    unit: opts.unit ?? "usd",
    currency: opts.currency === "native" ? "native" : undefined,
  });
  return rows(data).map((r) => apiCandle(r));
};
