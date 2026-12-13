"use client";
/**
 * Price and market-cap alerts on the open token, for the trading panel.
 * Kept by this Trade UI's server (server/alerts.mjs), fired from the API's
 * live feed; AlertNotifier shows them.
 */
import React, { useMemo, useState } from "react";
import { getActiveChain } from "../../lib/chains";
import { alertsApi, useAutomation, type TriggerMetric } from "../../lib/automation/client";
import { useAlertSound } from "../../hooks/useNotifPrefs";
import { notificationsAllowed, requestNotifications } from "./AlertNotifier";
import { plain, usdText } from "./format";
import s from "./automation.module.css";

interface Props {
  mint: string;
  symbol?: string | null;
  name?: string | null;
  image?: string | null;
  priceUsd?: number | null;
  marketCapUsd?: number | null;
}

export function AlertPanel({ mint, symbol, name, image, priceUsd, marketCapUsd }: Props) {
  const chain = getActiveChain();
  const { alerts } = useAutomation();
  const [metric, setMetric] = useState<TriggerMetric>("price");
  const [op, setOp] = useState<"above" | "below">("above");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [perm, setPerm] = useState(notificationsAllowed());
  const [sound, setSound] = useAlertSound();

  const now = metric === "mcap" ? marketCapUsd ?? null : priceUsd ?? null;
  const mine = useMemo(
    () => alerts.filter((a) => a.chain === chain && a.token.toLowerCase() === mint.toLowerCase()),
    [alerts, chain, mint],
  );

  const v = Number(value);
  const atOnce = now != null && value.trim() !== "" && v > 0 && (op === "above" ? now >= v : now <= v);

  const fromPct = (p: number) => {
    if (now == null) return;
    setOp(p >= 0 ? "above" : "below");
    setValue(plain(now * (1 + p / 100)));
  };

  async function create() {
    setError(null);
    if (!value.trim() || !Number.isFinite(v) || v <= 0) {
      setError(`Enter the ${metric === "mcap" ? "market cap" : "price"} in USD`);
      return;
    }
    setBusy(true);
    try {
      await alertsApi.create({ chain, token: mint, metric, op, value: v, symbol: symbol ?? null, name: name ?? null, image: image ?? null });
      setValue("");
      if (perm === "default") setPerm(await requestNotifications());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.panel}>
      <div className={s.spread}>
        <span className={s.label}>Alert on</span>
        <div className={s.seg}>
          <button type="button" data-on={metric === "price"} onClick={() => setMetric("price")}>Price</button>
          <button type="button" data-on={metric === "mcap"} onClick={() => setMetric("mcap")}>Market cap</button>
        </div>
      </div>
      <div className={s.spread}>
        <span className={s.muted}>Now</span>
        <span className={s.mono} style={{ color: "var(--paper)" }}>{usdText(metric, now)}</span>
      </div>
      <div className={s.row}>
        <div className={s.seg}>
          <button type="button" data-on={op === "above"} onClick={() => setOp("above")}>Above</button>
          <button type="button" data-on={op === "below"} onClick={() => setOp("below")}>Below</button>
        </div>
        <div className={s.field} style={{ flex: 1 }}>
          <input aria-label="Alert value in USD" inputMode="decimal" placeholder="0.0" value={value}
            onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))} />
          <span className={s.unit}>USD</span>
        </div>
      </div>
      <div className={s.rowWrap}>
        {[-50, -20, -10, 10, 25, 50, 100].map((p) => (
          <button key={p} type="button" className={s.chip} disabled={now == null} onClick={() => fromPct(p)}>{p > 0 ? "+" : ""}{p}%</button>
        ))}
      </div>
      {atOnce ? <div className={s.warn}>The {metric === "mcap" ? "market cap" : "price"} is already {op} this value: the alert fires at once.</div> : null}
      {error ? <div className={s.error} role="alert">{error}</div> : null}
      <button type="button" className={s.btn} disabled={busy} onClick={create}>{busy ? "Saving…" : "Create alert"}</button>
      <label className={s.row} style={{ fontSize: 12, gap: 6, cursor: "pointer" }}>
        <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} /> Play a sound when an alert fires
      </label>
      <div className={s.small}>
        Fires once, with a browser notification and a sound while Trade UI is open. Kept on this server and watched while
        the vault is unlocked.
        {perm === "denied" ? " Notifications are blocked for this site: allow them in the browser to see alerts outside this tab." : null}
        {perm === "default" ? (
          <> <button type="button" className={s.btnGhost} style={{ marginLeft: 4 }} onClick={async () => setPerm(await requestNotifications())}>Allow notifications</button></>
        ) : null}
      </div>
      {mine.length ? (
        <div className={s.levels}>
          <span className={s.label}>Alerts on this token</span>
          {mine.map((a) => (
            <div key={a.id} className={s.spread} style={{ fontSize: 12, flexWrap: "wrap", rowGap: 4 }}>
              <span className={s.trunc} style={{ minWidth: 0 }}>{a.op === "above" ? "≥" : "≤"} {usdText(a.metric, a.value)}{a.metric === "mcap" ? " MC" : ""}</span>
              <span className={s.row} style={{ marginLeft: "auto" }}>
                <span className={`${s.badge} ${s[`b_${a.status}`] ?? ""}`}>{a.status === "fired" ? "Fired" : "Armed"}</span>
                {a.status === "fired" ? (
                  <button type="button" className={s.btnGhost} onClick={() => alertsApi.rearm(a.id).catch((e) => setError(e.message))}>Arm again</button>
                ) : null}
                <button type="button" className={s.btnGhost} onClick={() => alertsApi.remove(a.id).catch((e) => setError(e.message))}>Delete</button>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
