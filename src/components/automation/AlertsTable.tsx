"use client";
/** Every alert of this Trade UI, live from its server. */
import { withBasePath } from "../../lib/basePath";
import React, { useState } from "react";
import { useClientNav } from "../shell/ClientPages";
import { ChainIcon } from "../atoms";
import { shortAddr } from "../../lib/format";
import { tokenHref } from "../../lib/tokenHref";
import type { ChainId } from "../../lib/chains";
import { alertsApi, type Alert } from "../../lib/automation/client";
import { usdText } from "./format";
import s from "./automation.module.css";

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function AlertsTable({ alerts, chain }: { alerts: Alert[]; chain: ChainId | "all" }) {
  const { navigate } = useClientNav();
  const [error, setError] = useState<string | null>(null);
  const rows = alerts.filter((a) => chain === "all" || a.chain === chain);
  const act = (p: Promise<unknown>) => p.then(() => setError(null)).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  if (!rows.length) return <div className={s.empty}>No alerts. Create one from a token&apos;s trading panel: Alert.</div>;
  return (
    <>
      {error ? <div className={s.error} role="alert" style={{ padding: "8px 12px" }}>{error}</div> : null}
      <table className={s.table}>
        <thead>
          <tr><th>Token</th><th>When</th><th>Status</th><th>Fired at</th><th>Created</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td data-th="Token">
                <span className={s.tokenCell}>
                  <ChainIcon id={a.chain} size={14} />
                  <a href={withBasePath(tokenHref(a.token, a.chain))} onClick={(e) => { e.preventDefault(); navigate(tokenHref(a.token, a.chain)); }}>
                    {a.symbol || shortAddr(a.token)}
                  </a>
                </span>
              </td>
              <td data-th="When" className={s.mono}>
                {a.metric === "mcap" ? "MC " : "Price "}{a.op === "above" ? "≥" : "≤"} {usdText(a.metric, a.value)}
              </td>
              <td data-th="Status"><span className={`${s.badge} ${s[`b_${a.status}`] ?? ""}`}>{a.status === "fired" ? "Fired" : "Armed"}</span></td>
              <td data-th="Fired at" className={s.mono}>
                {a.firedAt ? `${usdText(a.metric, a.firedValue)} · ${when(a.firedAt)}` : "–"}
              </td>
              <td data-th="Created">{when(a.createdAt)}</td>
              <td data-th="">
                <span className={s.actions}>
                  {a.status === "fired" ? <button type="button" className={s.btnGhost} onClick={() => act(alertsApi.rearm(a.id))}>Arm again</button> : null}
                  <button type="button" className={s.btnGhost} onClick={() => act(alertsApi.remove(a.id))}>Delete</button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
