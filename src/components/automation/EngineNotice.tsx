"use client";
/**
 * What the user must know about orders and alerts, where they are placed:
 * they run on this Trade UI's server only while the vault is unlocked, and
 * the feed that fires them is live or not.
 */
import React, { useEffect, useState } from "react";
import { auth } from "../../lib/vault/client";
import { useAutomation } from "../../lib/automation/client";
import s from "./automation.module.css";

export function useAutoLockMinutes(): number | null {
  const [m, setM] = useState<number | null>(null);
  useEffect(() => {
    let off = false;
    auth.status().then((st) => { if (!off) setM(st.autoLockMinutes); }).catch(() => {});
    return () => { off = true; };
  }, []);
  return m;
}

export function EngineNotice({ compact = false }: { compact?: boolean }) {
  const { status } = useAutomation();
  const minutes = useAutoLockMinutes();
  const feed = status?.feed ?? "idle";
  const dot = feed === "live" ? s.dotLive : feed === "down" ? s.dotDown : "";
  const feedText = feed === "live"
    ? "Live: the server is watching the API's push channel."
    : feed === "down"
      ? "The server cannot reach the API's push channel right now: nothing fires until it is back."
      : feed === "connecting"
        ? "Connecting to the API's push channel…"
        : "Nothing to watch yet.";
  const lockText = minutes === 0
    ? "Auto-lock is off, so they keep running while this server runs."
    : minutes != null
      ? `Auto-lock is ${minutes} min: after that long without activity the vault locks and they stop until you unlock (Settings → Security).`
      : "";
  if (compact) {
    return (
      <div className={`${s.notice} ${minutes ? s.warn : ""}`} role="note">
        <span className={`${s.dot} ${dot}`} aria-hidden="true" />
        <span>
          Runs on this Trade UI&apos;s server while the vault is unlocked: locked, nothing can sign.
          {minutes ? ` Auto-lock is ${minutes} min.` : minutes === 0 ? " Auto-lock is off." : ""} See Orders for details.
        </span>
      </div>
    );
  }
  return (
    <div className={`${s.notice} ${minutes ? s.warn : ""}`} role="note">
      <span className={`${s.dot} ${dot}`} aria-hidden="true" />
      <span>
        {feedText}{" "}
        Orders and alerts run on this Trade UI&apos;s server, and only while the vault is unlocked: locked, it has no key to
        sign with. {lockText} A stopped server fires nothing; at the next unlock they start again from where they were,
        and an order already sent is looked up on chain, never sent twice.
      </span>
    </div>
  );
}
