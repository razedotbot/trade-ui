"use client";

/**
 * /tracker — follow any wallet on any chain: its swaps live from the API's
 * `wallet` channel (a snapshot of its latest trades, then each new one), a
 * label, filters, and the same token bought or sold from the feed in one
 * click with the wallets selected for that chain. The list of wallets is
 * kept in the vault (server/tracked.mjs).
 */
import { withBasePath } from "../../lib/basePath";
import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useChain } from "../../contexts/ChainContext";
import { useApp } from "../../contexts/AppContext";
import { useUserPreference } from "../../hooks/useUserPreference";
import { useTradeSettings, useWalletTrade } from "../../hooks/useWalletTrade";
import { activeWalletIdsFor } from "../../hooks/useUserWallets";
import { RazeWebSocket } from "../../api/websocket";
import { useClientNav } from "../../components/shell/ClientPages";
import { ChainIcon, TokenIcon } from "../../components/atoms";
import { CHAINS, CHAIN_LIST, explorerAccountUrl, explorerTxUrl, isEvmChain, type ChainId } from "../../lib/chains";
import { fmtUsd, shortAddr } from "../../lib/format";
import { formatAge, useLiveAge } from "../../lib/ageRegistry";
import { tokenHref } from "../../lib/tokenHref";
import { trackedApi, type TrackedWallet } from "../../lib/automation/client";
import s from "../../components/automation/automation.module.css";

/** Wallet × chain subscriptions the tracker may hold on the browser's socket
 *  (the API allows 200 per socket; the rest of the app needs room too). */
const MAX_SUBS = 60;
const MAX_ROWS = 600;
const EVM_CHAINS = CHAIN_LIST.filter((c) => c.family === "evm").map((c) => c.id);
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;

/** What one click buys, in each chain's coin; editable above the feed. */
const DEFAULT_BUY: Record<ChainId, string> = {
  sol: "0.1", eth: "0.01", bsc: "0.05", base: "0.01", robinhood: "0.01",
  arc: "10", xlayer: "0.2", monad: "500", elysium: "0.5",
};
const DEFAULT_SELL_PCT = "100";

interface Row {
  key: string;
  chain: ChainId;
  wallet: string;
  side: "buy" | "sell";
  token: string;
  symbol: string;
  name: string;
  image: string | null;
  usd: number | null;
  time: number;
  signature: string;
}

const sameWallet = (a: string, b: string) => (EVM_RE.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

function toRow(chain: ChainId, wallet: string, t: Record<string, unknown>): Row | null {
  const token = String(t.tokenMint ?? "");
  const time = Number(t.timestamp ?? 0);
  if (!token || !time) return null;
  return {
    key: `${chain}:${String(t.id || t.signature)}`,
    chain,
    wallet,
    side: t.transactionType === "sell" ? "sell" : "buy",
    token,
    symbol: String(t.tokenSymbol ?? "") || shortAddr(token),
    name: String(t.tokenName ?? ""),
    image: typeof t.tokenImage === "string" ? t.tokenImage : null,
    usd: typeof t.usdValue === "number" && Number.isFinite(t.usdValue) ? t.usdValue : null,
    time,
    signature: String(t.signature ?? ""),
  };
}

function Age({ t }: { t: number }) {
  const ref = useLiveAge<HTMLSpanElement>(t);
  return <span ref={ref} className={s.muted}>{formatAge(t)}</span>;
}

const FeedRow = memo(function FeedRow({ r, label, buyText, onBuy, onSell, busy, open }: {
  r: Row; label: string; buyText: string; busy: boolean;
  onBuy: (r: Row) => void; onSell: (r: Row) => void; open: (r: Row) => void;
}) {
  return (
    <div className={s.feedRow}>
      <a className={s[`side_${r.side}`]} href={explorerTxUrl(r.signature, r.chain)} target="_blank" rel="noreferrer"
        style={{ textDecoration: "none" }} title="Open the transaction">{r.side === "buy" ? "BUY" : "SELL"}</a>
      <span className={s.tokenCell}>
        <TokenIcon token={{ mint_address: r.token, symbol: r.symbol, image: r.image ?? undefined, chain: r.chain }} size={20} />
        <a className={s.trunc} href={withBasePath(tokenHref(r.token, r.chain))} onClick={(e) => { e.preventDefault(); open(r); }} title={r.name || r.token}>
          {r.symbol}
        </a>
        <ChainIcon id={r.chain} size={12} />
      </span>
      <span className={`${s.trunc} ${s.muted}`} title={r.wallet}>{label}</span>
      <span className={s.mono} style={{ color: "var(--paper)" }}>{r.usd == null ? "–" : fmtUsd(r.usd)}</span>
      <Age t={r.time} />
      <span className={s.actions}>
        <button type="button" className={s.btnGhost} disabled={busy} onClick={() => onBuy(r)} title="Buy this token with the wallets selected for its chain">{buyText}</button>
        <button type="button" className={s.btnGhost} disabled={busy} onClick={() => onSell(r)} title="Sell this token from the wallets selected for its chain">Sell</button>
      </span>
    </div>
  );
});

function WalletItem({ t, hidden, onToggle, onChanged }: {
  t: TrackedWallet; hidden: boolean; onToggle: () => void; onChanged: (msg?: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(t.label ?? "");
  const save = () => {
    setEditing(false);
    if ((t.label ?? "") === label.trim()) return;
    trackedApi.update(t.id, { label: label.trim() || null }).then(() => onChanged()).catch((e) => onChanged(e.message));
  };
  const toggleChain = (c: ChainId) => {
    const next = t.chains.includes(c) ? t.chains.filter((x) => x !== c) : [...t.chains, c];
    if (!next.length) return;
    trackedApi.update(t.id, { chains: next }).then(() => onChanged()).catch((e) => onChanged(e.message));
  };
  return (
    <div className={s.walletItem} data-off={hidden}>
      <input type="checkbox" checked={!hidden} onChange={onToggle} aria-label={`Show ${t.label || t.address} in the feed`} />
      <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 3 }}>
        {editing ? (
          <input autoFocus value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
            style={{ background: "var(--ink-0)", border: "1px solid var(--line)", color: "var(--paper)", borderRadius: 4, padding: "2px 6px", fontSize: 13 }} />
        ) : (
          <button type="button" className={s.walletName} onClick={() => setEditing(true)} title="Rename"
            style={{ background: "transparent", border: 0, padding: 0, textAlign: "left", cursor: "text" }}>
            {t.label || shortAddr(t.address)}
          </button>
        )}
        <span className={s.row} style={{ gap: 6 }}>
          <a className={s.link} href={explorerAccountUrl(t.address, t.chains[0])} target="_blank" rel="noreferrer">{shortAddr(t.address, 5)}</a>
          {t.family === "evm" ? EVM_CHAINS.map((c) => (
            <button key={c} type="button" onClick={() => toggleChain(c)} title={`${CHAINS[c].name}: ${t.chains.includes(c) ? "followed" : "not followed"}`}
              style={{ background: "transparent", border: 0, padding: 0, cursor: "pointer", opacity: t.chains.includes(c) ? 1 : 0.25, lineHeight: 0 }}>
              <ChainIcon id={c} size={12} />
            </button>
          )) : <ChainIcon id="sol" size={12} />}
        </span>
      </div>
      <button type="button" className={s.x} aria-label="Stop following" title="Stop following"
        onClick={() => trackedApi.remove(t.id).then(() => onChanged()).catch((e) => onChanged(e.message))}>×</button>
    </div>
  );
}

export default function TrackerPage() {
  usePageTitle("Tracker");
  const { chainId } = useChain();
  const { pushToast } = useApp();
  const { navigate } = useClientNav();
  const settings = useTradeSettings();
  const { trade, busy } = useWalletTrade();
  const [tracked, setTracked] = useState<TrackedWallet[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useUserPreference<string[]>("tracker.hidden.v1", EMPTY);
  const [buyAmounts, setBuyAmounts] = useUserPreference<Record<string, string>>("tracker.buyAmounts.v1", DEFAULT_BUY);
  const [sellPct, setSellPct] = useUserPreference<string>("tracker.sellPct.v1", DEFAULT_SELL_PCT);
  const [rows, setRows] = useState<Row[]>([]);
  const [side, setSide] = useState<"all" | "buy" | "sell">("all");
  const [chainFilter, setChainFilter] = useState<ChainId | "all">("all");
  const [minUsd, setMinUsd] = useState("");
  const [query, setQuery] = useState("");

  // The add form.
  const [address, setAddress] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newChains, setNewChains] = useState<ChainId[]>([]);
  const addrFamily = SOL_RE.test(address.trim()) ? "sol" : EVM_RE.test(address.trim()) ? "evm" : null;

  const reload = useCallback((msg?: string) => {
    if (msg) setError(msg);
    trackedApi.list().then((r) => { setTracked(r.tracked); setLoaded(true); if (!msg) setError(null); })
      .catch((e) => { setError(e.message); setLoaded(true); });
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // Subscriptions: every followed wallet on each of its chains, within MAX_SUBS.
  const pairs = useMemo(() => {
    const out: Array<{ address: string; chain: ChainId }> = [];
    for (const t of tracked) for (const c of t.chains) out.push({ address: t.address, chain: c });
    return out;
  }, [tracked]);
  const subscribed = pairs.slice(0, MAX_SUBS);
  const subsKey = subscribed.map((p) => `${p.chain}:${p.address}`).join(",");

  useEffect(() => {
    const ws = RazeWebSocket.getInstance();
    for (const p of subscribed) ws.subscribeWalletTrades(p.address, p.chain);
    const off = ws.on("wallet_trade", (msg) => {
      const chain = String(msg.chain ?? "") as ChainId;
      const wallet = String(msg.wallet ?? "");
      if (!subscribed.some((p) => p.chain === chain && sameWallet(p.address, wallet))) return;
      const incoming = (msg.snapshot ? (msg.trades as Record<string, unknown>[]) : [msg.trade as Record<string, unknown>])
        .map((t) => toRow(chain, wallet, t ?? {}))
        .filter((r): r is Row => r !== null);
      if (!incoming.length) return;
      setRows((prev) => {
        const by = new Map(prev.map((r) => [r.key, r]));
        for (const r of incoming) by.set(r.key, r);
        return [...by.values()].sort((a, b) => b.time - a.time).slice(0, MAX_ROWS);
      });
    });
    return () => {
      off();
      for (const p of subscribed) ws.unsubscribeWalletTrades(p.address, p.chain);
    };
    // subsKey names the subscriptions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subsKey]);

  const labelOf = useCallback((wallet: string) => {
    const t = tracked.find((x) => sameWallet(x.address, wallet));
    return t?.label || shortAddr(wallet);
  }, [tracked]);

  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const min = Number(minUsd) || 0;
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => rows.filter((r) => {
    const t = tracked.find((x) => sameWallet(x.address, r.wallet));
    if (!t || hiddenSet.has(t.id) || !t.chains.includes(r.chain)) return false;
    if (side !== "all" && r.side !== side) return false;
    if (chainFilter !== "all" && r.chain !== chainFilter) return false;
    if (min > 0 && (r.usd ?? 0) < min) return false;
    if (q && !r.symbol.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q) && r.token.toLowerCase() !== q) return false;
    return true;
  }).slice(0, 200), [rows, tracked, hiddenSet, side, chainFilter, min, q]);

  const chainsInUse = useMemo(() => CHAIN_LIST.filter((c) => tracked.some((t) => t.chains.includes(c.id))), [tracked]);

  const onBuy = useCallback((r: Row) => {
    const amount = Number(buyAmounts[r.chain] ?? DEFAULT_BUY[r.chain]);
    if (!activeWalletIdsFor(r.chain).length) {
      pushToast({ title: "NO WALLET", body: `Pick the wallets that trade on ${CHAINS[r.chain].name} in the top bar first.`, tone: "error" });
      return;
    }
    void trade({ side: "buy", mint: r.token, solAmount: amount, ...settings }, undefined, r.chain);
  }, [buyAmounts, pushToast, settings, trade]);

  const onSell = useCallback((r: Row) => {
    if (!activeWalletIdsFor(r.chain).length) {
      pushToast({ title: "NO WALLET", body: `Pick the wallets that trade on ${CHAINS[r.chain].name} in the top bar first.`, tone: "error" });
      return;
    }
    void trade({ side: "sell", mint: r.token, percentage: Math.min(100, Math.max(1, Number(sellPct) || 100)), ...settings }, undefined, r.chain);
  }, [pushToast, sellPct, settings, trade]);

  const open = useCallback((r: Row) => navigate(tokenHref(r.token, r.chain)), [navigate]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const a = address.trim();
    if (!addrFamily) { setError("Paste a Solana or EVM wallet address"); return; }
    const chains = addrFamily === "sol" ? ["sol" as ChainId] : newChains.length ? newChains : (isEvmChain(chainId) ? [chainId] : EVM_CHAINS);
    try {
      await trackedApi.add({ address: a, chains, label: newLabel.trim() || null });
      setAddress("");
      setNewLabel("");
      setNewChains([]);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className={s.page}>
      <div className={s.pageInner}>
        <div className={s.pageHead}>
          <h1 className={s.title}>Wallet tracker</h1>
          <span className={s.small}>{tracked.length} followed · live from the API&apos;s wallet channel</span>
        </div>
        {error ? <div className={s.error} role="alert">{error}</div> : null}
        <div className={s.trackerGrid}>
          <div className={`${s.card}`}>
            <form onSubmit={add} className={s.panel} style={{ borderBottom: "1px solid var(--line-soft)" }}>
              <span className={s.label}>Follow a wallet</span>
              <div className={s.field}>
                <input aria-label="Wallet address" placeholder="Address (Solana or 0x…)" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} />
              </div>
              <div className={s.field}>
                <input aria-label="Label" placeholder="Label (optional)" value={newLabel} maxLength={40} onChange={(e) => setNewLabel(e.target.value)} />
              </div>
              {addrFamily === "evm" ? (
                <div className={s.rowWrap}>
                  {EVM_CHAINS.map((c) => {
                    const on = newChains.length ? newChains.includes(c) : (isEvmChain(chainId) ? c === chainId : true);
                    return (
                      <button key={c} type="button" className={s.chip} style={{ opacity: on ? 1 : 0.4, display: "inline-flex", gap: 4, alignItems: "center" }}
                        onClick={() => {
                          const base = newChains.length ? newChains : (isEvmChain(chainId) ? [chainId] : EVM_CHAINS);
                          setNewChains(base.includes(c) ? base.filter((x) => x !== c) : [...base, c]);
                        }}>
                        <ChainIcon id={c} size={11} />{CHAINS[c].label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <button type="submit" className={s.btn} disabled={!addrFamily}>Follow</button>
            </form>
            <div className={s.walletList}>
              {!loaded ? <div className={s.empty}>Loading…</div> : tracked.length === 0 ? (
                <div className={s.empty}>No wallet followed yet.</div>
              ) : tracked.map((t) => (
                <WalletItem key={t.id} t={t} hidden={hiddenSet.has(t.id)} onChanged={reload}
                  onToggle={() => setHidden(hiddenSet.has(t.id) ? hidden.filter((x) => x !== t.id) : [...hidden, t.id])} />
              ))}
            </div>
            {pairs.length > MAX_SUBS ? (
              <div className={s.small} style={{ padding: "8px 12px" }}>
                Following {MAX_SUBS} of {pairs.length} wallet × chain pairs live: turn off chains you do not need.
              </div>
            ) : null}
          </div>

          <div className={s.card}>
            <div className={s.panel} style={{ borderBottom: "1px solid var(--line-soft)" }}>
              <div className={s.rowWrap} style={{ justifyContent: "space-between" }}>
                <div className={s.seg} role="tablist" aria-label="Side">
                  {(["all", "buy", "sell"] as const).map((v) => (
                    <button key={v} type="button" data-on={side === v} onClick={() => setSide(v)}>{v === "all" ? "All" : v === "buy" ? "Buys" : "Sells"}</button>
                  ))}
                </div>
                <div className={s.rowWrap}>
                  <div className={s.field} style={{ padding: "5px 8px", width: 130 }}>
                    <select aria-label="Chain" value={chainFilter} onChange={(e) => setChainFilter(e.target.value as ChainId | "all")}>
                      <option value="all">All chains</option>
                      {CHAIN_LIST.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div className={s.field} style={{ padding: "5px 8px", width: 110 }}>
                    <span className={s.unit}>≥ $</span>
                    <input aria-label="Minimum USD" inputMode="decimal" placeholder="0" value={minUsd} onChange={(e) => setMinUsd(e.target.value.replace(/[^0-9.]/g, ""))} />
                  </div>
                  <div className={s.field} style={{ padding: "5px 8px", width: 140 }}>
                    <input aria-label="Token" placeholder="Token" value={query} onChange={(e) => setQuery(e.target.value)} />
                  </div>
                </div>
              </div>
              <details className={s.oneClick}>
                <summary>
                  <span className={s.label}>One-click amounts</span>
                  <span className={s.muted}>Sell {sellPct || 0}% · Buy {(chainsInUse.length ? chainsInUse : [CHAINS[chainId]]).slice(0, 3).map((c) => `${buyAmounts[c.id] ?? DEFAULT_BUY[c.id]} ${c.symbol}`).join(", ")}{chainsInUse.length > 3 ? ", …" : ""}</span>
                </summary>
              <div className={s.rowWrap}>
                {(chainsInUse.length ? chainsInUse : [CHAINS[chainId]]).map((c) => (
                  <div key={c.id} className={s.field} style={{ padding: "4px 8px", width: 132 }} title={`What Buy spends on ${c.name}`}>
                    <ChainIcon id={c.id} size={11} />
                    <input aria-label={`Buy amount on ${c.name}`} inputMode="decimal" value={buyAmounts[c.id] ?? DEFAULT_BUY[c.id]}
                      onChange={(e) => setBuyAmounts({ ...buyAmounts, [c.id]: e.target.value.replace(/[^0-9.]/g, "") })} />
                    <span className={s.unit}>{c.symbol}</span>
                  </div>
                ))}
                <div className={s.field} style={{ padding: "4px 8px", width: 96 }} title="What Sell sells of the position">
                  <span className={s.unit}>Sell</span>
                  <input aria-label="Sell share" inputMode="decimal" value={sellPct} onChange={(e) => setSellPct(e.target.value.replace(/[^0-9.]/g, ""))} />
                  <span className={s.unit}>%</span>
                </div>
              </div>
              <span className={s.small}>Buy and Sell trade the row&apos;s token on its chain, with the wallets selected for that chain in the top bar, at your slippage.</span>
              </details>
            </div>
            {shown.length === 0 ? (
              <div className={s.empty}>{tracked.length ? "No trades match yet: new ones appear here as they land." : "Follow a wallet to see its trades here."}</div>
            ) : shown.map((r) => (
              <FeedRow key={r.key} r={r} label={labelOf(r.wallet)} busy={busy} onBuy={onBuy} onSell={onSell} open={open}
                buyText={`Buy ${buyAmounts[r.chain] ?? DEFAULT_BUY[r.chain]} ${CHAINS[r.chain].symbol}`} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const EMPTY: string[] = [];
