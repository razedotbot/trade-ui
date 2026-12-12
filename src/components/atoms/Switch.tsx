"use client";
import React from "react";

/** An on/off switch. `size` is its height in px; the width follows. */
export function Switch({
  on,
  onChange,
  disabled,
  size = 22,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  size?: number;
  /** accessible name, when no visible label names it */
  label?: string;
}) {
  const knob = size - 4;
  const width = Math.round(size * 1.8);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      style={{
        position: "relative",
        width, height: size, flexShrink: 0,
        borderRadius: 999,
        border: 0,
        padding: 0,
        background: on ? "var(--accent)" : "var(--ink-3)",
        cursor: disabled ? "not-allowed" : "pointer",
        transition: "background 140ms",
      }}
    >
      <span style={{
        position: "absolute", top: 2, left: on ? width - knob - 2 : 2,
        width: knob, height: knob, borderRadius: 999,
        background: "#fff",
        transition: "left 140ms",
      }} />
    </button>
  );
}
