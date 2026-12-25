"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Icon } from "../atoms";
import { TokenRow } from "../TokenRow";
import { useApp } from "../../contexts/AppContext";
import { useClientNav } from "./ClientPages";
import { lockNow } from "./LockGate";
import { useLiveTradePrices } from "../../hooks/useLiveTradePrices";
import { useSolPrice } from "../../hooks/useSolPrice";
import { useTokenSearch } from "../../hooks/useTokenSearch";
import type { TokenEvent } from "../../types";
import { isEvmAddress, isSolAddress } from "../../lib/address";
import { tokenHref } from "../../lib/tokenHref";
import { WalletLabel } from "../../hooks/useWalletLabels";
import { useIsPhone } from "../../hooks/useMediaQuery";

export function SearchModal() {
  const { searchOpen, setSearchOpen, openWalletModal } = useApp();
  const { navigate } = useClientNav();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  // Enter pressed before the answer (a pasted address): it opens on arrival.
  const enterEarly = useRef(false);
  const solPrice = useSolPrice();
  const text = q.trim();
  const { tokens, error, settled } = useTokenSearch(q);
  // An address no token answers to: a wallet.
  const wallet = settled && !error && tokens.length === 0 && (isSolAddress(text) || isEvmAddress(text));

  useEffect(() => {
    enterEarly.current = false;
    if (!searchOpen) return;
    setQ("");
    setTimeout(() => ref.current?.focus(), 50);
  }, [searchOpen]);

  const visibleMints = useMemo(() => tokens.map((t) => t.mint_address), [tokens]);
  const liveMap = useLiveTradePrices(visibleMints);

  const actions: Array<{ id: string; icon: React.ReactNode; label: string; hint: string; run: () => void }> = [
    { id: "discover", icon: Icon.trend(12), label: "Go to Discover", hint: "G D", run: () => { setSearchOpen(false); navigate("/discover"); } },
    { id: "monitor", icon: Icon.deploy(12), label: "Go to Trenches", hint: "G T", run: () => { setSearchOpen(false); navigate("/trenches"); } },
    { id: "portfolio", icon: Icon.portfolio(12), label: "Go to Portfolio", hint: "G P", run: () => { setSearchOpen(false); navigate("/portfolio"); } },
    { id: "wallets", icon: Icon.wallet(12), label: "Manage wallets", hint: "G W", run: () => { setSearchOpen(false); navigate("/portfolio"); } },
    { id: "swap", icon: Icon.swap(12), label: "Go to Swap", hint: "G S", run: () => { setSearchOpen(false); navigate("/swap"); } },
    { id: "deploy", icon: Icon.rocket(12), label: "Launch a token (Deploy)", hint: "G L", run: () => { setSearchOpen(false); navigate("/deploy"); } },
    { id: "orders", icon: Icon.clock(12), label: "Go to Orders", hint: "G O", run: () => { setSearchOpen(false); navigate("/orders"); } },
    { id: "tracker", icon: Icon.eye(12), label: "Go to the wallet tracker", hint: "G R", run: () => { setSearchOpen(false); navigate("/tracker"); } },
    { id: "lock", icon: Icon.lock(12), label: "Lock Trade UI", hint: "", run: () => { setSearchOpen(false); void lockNow(); } },
  ];

  // One address can be a token on several EVM chains: the row's chain opens.
  function pick(t: TokenEvent) {
    setSearchOpen(false);
    navigate(tokenHref(t.mint_address, t.chain));
  }

  function pickWallet() {
    setSearchOpen(false);
    openWalletModal(text);
  }

  useEffect(() => {
    setActive(0);
    if (!settled || !enterEarly.current) return;
    enterEarly.current = false;
    if (tokens[0]) pick(tokens[0]);
    else if (wallet) pickWallet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens, settled]);

  const isPhone = useIsPhone();

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.max(0, Math.min(a + 1, tokens.length - 1))); }
    if (e.key === "ArrowUp")   { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    if (e.key === "Enter" && text) {
      e.preventDefault();
      if (!settled) enterEarly.current = true;
      else if (tokens[active]) pick(tokens[active]);
      else if (wallet) pickWallet();
    }
  }

  return (
    <Modal open={searchOpen} onClose={() => setSearchOpen(false)} width={560} align="top" mobileVariant={isPhone ? "sheet" : "center"}>
      <div style={{
        display: "flex", alignItems: "center", gap: 10,
        padding: "14px 16px",
        borderBottom: "1px solid var(--line-soft)",
      }}>
        <span style={{ color: "var(--paper-3)" }}>{Icon.search(16)}</span>
        <input
          ref={ref}
          value={q}
          onChange={(e) => { enterEarly.current = false; setQ(e.target.value); }}
          onKeyDown={onKey}
          placeholder="Search tokens, wallets, contracts…"
          style={{
            flex: 1, background: "transparent", border: 0, outline: 0,
            fontSize: 14, color: "var(--paper)",
          }}
        />
        {!isPhone && <span className="kbd">esc</span>}
      </div>

      <div className="app-scroll" style={{ overflow: "auto", maxHeight: isPhone ? "60dvh" : 440 }}>
        {!text && (
          <div style={{ padding: "6px 10px" }}>
            <div className="eyebrow" style={{ padding: "10px 8px 4px" }}>ACTIONS</div>
            {actions.map((a) => (
              <button
                key={a.id}
                onClick={a.run}
                style={{
                  display: "flex", alignItems: "center", gap: 10,
                  width: "100%", textAlign: "left",
                  padding: "9px 10px",
                  borderRadius: 4,
                  fontSize: 13, color: "var(--paper-2)",
                  background: "transparent",
                  transition: "background 120ms",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--ink-2)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <span style={{ color: "var(--paper-3)" }}>{a.icon}</span>
                <span style={{ flex: 1 }}>{a.label}</span>
                {a.hint && <span className="kbd">{a.hint}</span>}
              </button>
            ))}
          </div>
        )}

        {wallet && (
          <button
            onClick={pickWallet}
            style={{
              display: "flex", alignItems: "center", gap: 12,
              padding: "10px 16px", width: "100%",
              background: "transparent",
              borderLeft: "2px solid var(--accent)",
              textAlign: "left",
            }}
          >
            <span style={{
              width: 28, height: 28,
              display: "inline-flex", alignItems: "center", justifyContent: "center",
              borderRadius: 4,
              color: "var(--paper-3)",
              background: "var(--ink-2)",
            }}>
              {Icon.wallet(13)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>WALLET</span>
                <span style={{ fontSize: 12, color: "var(--paper-2)" }}>Open wallet</span>
              </div>
              <div className="mono" style={{ marginTop: 2, fontSize: 10, color: "var(--paper-3)" }}>
                <WalletLabel address={text} chars={6} />
              </div>
            </div>
            <span style={{ color: "var(--paper-4)" }}>{Icon.arrowUp(10)}</span>
          </button>
        )}

        {text && tokens.length === 0 && !wallet && (
          <div style={{ padding: 24, textAlign: "center", color: "var(--paper-4)", fontSize: 12 }}>
            {!settled ? "Searching…" : error ?? `No matches for “${text}”`}
          </div>
        )}

        {tokens.length > 0 && (
          <div className="eyebrow" style={{ padding: "10px 16px 6px" }}>Results</div>
        )}

        {tokens.map((t, i) => (
          <TokenRow
            key={`${t.chain ?? ""}:${t.mint_address}`}
            t={t}
            live={liveMap.get(t.mint_address)}
            solPrice={solPrice ?? undefined}
            active={i === active}
            onClick={() => pick(t)}
          />
        ))}
      </div>

      {!isPhone && (
        <div style={{
          display: "flex", alignItems: "center", gap: 16,
          padding: "10px 16px",
          borderTop: "1px solid var(--line-soft)",
          fontSize: 10, color: "var(--paper-4)",
          fontFamily: "var(--font-mono)",
          letterSpacing: "0.05em",
        }}>
          <span><span className="kbd">↑↓</span> navigate</span>
          <span><span className="kbd">↵</span> open</span>
          <span><span className="kbd">esc</span> close</span>
        </div>
      )}
    </Modal>
  );
}
