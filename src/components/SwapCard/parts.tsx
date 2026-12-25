"use client";
/** What the Solana and the EVM swap cards share: limits, labels, formats,
 *  styles and the detail row. */
import React, { useEffect, useState, type ReactNode } from "react";
import { clampSlippageBps } from "../../api/localTrade";
import { demoBlocked, isDemo } from "../../lib/demo";
import type { SwapStage } from "../../lib/swap/execute";
import { DecimalInput } from "../atoms";

const SLIPPAGE_PRESETS = [10, 50, 100]; // bps
/** A quote older than this is not traded: a fresh one is asked. */
export const MAX_QUOTE_AGE_MS = 10_000;

const STAGE_LABEL: Record<SwapStage, string> = {
  quote: "Quoting…",
  sign: "Building, signing, sending…",
  confirm: "Confirming…",
};

/** An amount for reading: 2 decimals from 1,000, 4 from 1, else `small`. */
export function fmtAmount(n: number, small = 6): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  return n.toLocaleString("en-US", { maximumFractionDigits: abs >= 1000 ? 2 : abs >= 1 ? 4 : small });
}

/** Raw units → the exact decimal text for the amount field. */
export function rawToText(raw: bigint, decimals: number): string {
  if (raw <= 0n) return "";
  const s = raw.toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

/** `value` once it has not changed for `ms`, and a setter that settles a
 *  value at once (a "Max" or a flip, which need no wait). */
export function useDebounced<T>(value: T, ms = 300): readonly [T, (v: T) => void] {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return [settled, setSettled] as const;
}

export const box: React.CSSProperties = {
  background: "var(--ink-0)",
  border: "1px solid var(--line-soft)",
  borderRadius: 10,
  padding: "12px 14px",
};

export const chip: React.CSSProperties = {
  padding: "4px 8px",
  background: "var(--ink-2)",
  border: "1px solid var(--line-soft)",
  borderRadius: 6,
  color: "var(--paper-2)",
  fontSize: 11,
  fontFamily: "var(--font-mono)",
  cursor: "pointer",
};

export const micro: React.CSSProperties = {
  fontSize: 9.5,
  fontWeight: 700,
  letterSpacing: 0.9,
  textTransform: "uppercase",
  color: "var(--paper-4)",
};

/** The slippage of a swap card: three presets, or any other typed in percent. */
export function SlippageChoice({ bps, onChange }: { bps: number; onChange: (bps: number) => void }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      {SLIPPAGE_PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          aria-pressed={preset === bps}
          onClick={() => onChange(preset)}
          style={{ ...chip, ...(preset === bps ? { color: "var(--ink-0)", background: "var(--accent)", border: "1px solid var(--accent)" } : {}) }}
        >
          {preset / 100}%
        </button>
      ))}
      <DecimalInput
        label="Slippage in percent"
        value={bps / 100}
        onChange={(pct) => onChange(clampSlippageBps(pct * 100))}
        style={{ ...chip, width: 44, cursor: "text", textAlign: "right" }}
      />
      <span style={{ color: "var(--paper-4)" }}>%</span>
    </span>
  );
}

/** A card's button: it swaps, or says (`children`) why it cannot. */
export function SwapButton({ canSwap, stage, onSwap, children }: {
  canSwap: boolean;
  /** The swap under way, null when there is none. */
  stage: SwapStage | null;
  onSwap: () => void;
  children: ReactNode;
}) {
  const pressable = canSwap || isDemo();
  const lit = pressable || stage !== null;
  return (
    <button
      type="button"
      disabled={!pressable}
      onClick={() => (isDemo() ? demoBlocked("To swap") : onSwap())}
      style={{
        width: "100%", padding: "14px 16px", borderRadius: 999, border: 0,
        fontSize: 15, fontWeight: 700,
        background: lit ? "var(--buy)" : "var(--ink-2)",
        color: lit ? "var(--ink-0)" : "var(--paper-3)",
        cursor: pressable ? "pointer" : "not-allowed",
        opacity: stage ? 0.7 : 1,
      }}
    >
      {stage ? STAGE_LABEL[stage] : children}
    </button>
  );
}

/** A detail line: label, dotted leader, value. */
export function DRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, padding: "3px 0" }}>
      <span style={{ color: "var(--paper-3)" }}>{label}</span>
      <span style={{ flex: 1, borderBottom: "1px dotted var(--line-soft)", transform: "translateY(3px)" }} />
      <span style={{ color: "var(--paper)", fontFamily: "var(--font-mono)" }}>{children}</span>
    </div>
  );
}
