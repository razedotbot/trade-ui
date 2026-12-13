"use client";
/**
 * Shows the alerts this Trade UI's server fires (server/alerts.mjs): a
 * browser notification when allowed, a sound and a toast. Mounted once in
 * the shell. With several tabs open, the first to see an alert shows it:
 * the others find it marked in localStorage. An alert that fired while no
 * tab was open is shown at the next visit, within a day.
 */
import { useEffect, useRef } from "react";
import { useApp } from "../../contexts/AppContext";
import { useAlertSound, useNotifVolume } from "../../hooks/useNotifPrefs";
import { CHAINS } from "../../lib/chains";
import { onAlertFired, useAutomation, type Alert } from "../../lib/automation/client";
import { withBasePath } from "../../lib/basePath";
import { tokenHref } from "../../lib/tokenHref";
import { usdText } from "./format";

const SEEN_KEY = "trade-ui.alerts.shown.v1";
const LATE_MS = 24 * 3600_000;

export function notificationsAllowed(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

export async function requestNotifications(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** Marks `a` shown; false when another tab (or this one) already showed it. */
function claim(a: Alert): boolean {
  try {
    const seen = JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") as Record<string, number>;
    if (seen[a.id] === a.firedAt) return false;
    seen[a.id] = a.firedAt ?? 0;
    const cutoff = Date.now() - 7 * LATE_MS;
    for (const [k, v] of Object.entries(seen)) if (v < cutoff) delete seen[k];
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    return true;
  } catch {
    return true;
  }
}

/** Three rising notes, apart from the trade sounds. */
function chime(volume01: number) {
  if (volume01 <= 0) return;
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    const t0 = ctx.currentTime;
    [660, 880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "triangle";
      o.frequency.value = f;
      const t = t0 + i * 0.13;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.35 * volume01), t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.26);
    });
    setTimeout(() => void ctx.close().catch(() => {}), 1200);
  } catch { /* no audio */ }
}

export function describeAlert(a: Alert): string {
  const what = a.metric === "mcap" ? "market cap" : "price";
  const v = a.firedValue != null ? usdText(a.metric, a.firedValue) : "–";
  return `${a.symbol || a.token.slice(0, 6)} ${what} ${a.op === "above" ? "rose to" : "fell to"} ${v} (alert ${a.op === "above" ? "≥" : "≤"} ${usdText(a.metric, a.value)}) on ${CHAINS[a.chain]?.name ?? a.chain}`;
}

export function AlertNotifier() {
  const { pushToast } = useApp();
  const { alerts, ready } = useAutomation();
  const [sound] = useAlertSound();
  const [volume] = useNotifVolume();
  const lateDone = useRef(false);

  useEffect(() => {
    const show = (a: Alert, late = false) => {
      if (!claim(a)) return;
      const body = describeAlert(a);
      pushToast({ title: `${a.symbol || "Token"}${late ? " · while you were away" : ""}`, body, tone: "alert", duration: 12_000 });
      if (!late && sound) chime(volume / 100);
      if (notificationsAllowed() === "granted") {
        try {
          const n = new Notification(`Trade UI alert: ${a.symbol || "token"}`, {
            body,
            tag: `${a.id}:${a.firedAt}`,
            icon: a.image || withBasePath("/favicon.ico"),
          });
          n.onclick = () => {
            window.focus();
            window.location.assign(withBasePath(tokenHref(a.token, a.chain)));
          };
        } catch { /* some browsers only notify from a service worker */ }
      }
    };
    const off = onAlertFired((a) => show(a));
    if (ready && !lateDone.current) {
      lateDone.current = true;
      for (const a of alerts) {
        if (a.status === "fired" && a.firedAt && Date.now() - a.firedAt < LATE_MS) show(a, true);
      }
    }
    return off;
  }, [alerts, ready, pushToast, sound, volume]);

  return null;
}
