"use client";
/** The number field of the trade settings, and the two settings every trade
 *  uses: Settings → Trading and the trading panel show the same ones. */
import React, { useState } from "react";
import { clampSlippageBps } from "../../api/localTrade";
import { MIN_PRIORITY_FEE_LAMPORTS, usePriorityFee, useSlippage } from "../../hooks/useWalletTrade";

/** A decimal number typed by hand. While the field is edited it shows what was
 *  typed (a value formatted at every key cannot be typed over); each number
 *  goes to `onChange`, and leaving the field shows `value` again. */
export function DecimalInput({ value, onChange, label, style }: {
  value: number;
  onChange: (n: number) => void;
  label: string;
  style?: React.CSSProperties;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={typed ?? String(value)}
      onChange={(e) => {
        const text = e.target.value.replace(/[^0-9.]/g, "");
        setTyped(text);
        const n = parseFloat(text);
        if (Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => setTyped(null)}
      style={style}
    />
  );
}

export function SlippageInput({ style }: { style?: React.CSSProperties }) {
  const [bps, setBps] = useSlippage();
  return (
    <DecimalInput
      label="Slippage in percent"
      value={bps / 100}
      onChange={(pct) => setBps(clampSlippageBps(pct * 100))}
      style={style}
    />
  );
}

/** Solana only: an EVM trade pays the gas price of its chain. */
export function PriorityFeeInput({ style }: { style?: React.CSSProperties }) {
  const [lamports, setLamports] = usePriorityFee();
  return (
    <DecimalInput
      label="Priority fee in SOL"
      value={lamports / 1e9}
      onChange={(sol) => setLamports(Math.max(MIN_PRIORITY_FEE_LAMPORTS, Math.round(sol * 1e9)))}
      style={style}
    />
  );
}
