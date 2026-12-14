"use client";
/** The orders of this Trade UI, live from its server, with their actions. */
import { withBasePath } from "../../lib/basePath";
import React, { useEffect, useMemo, useState } from "react";
import { useClientNav } from "../shell/ClientPages";
import { ChainIcon } from "../atoms";
import { CHAINS, explorerTxUrl, isEvmChain, type ChainId } from "../../lib/chains";
import { shortAddr } from "../../lib/format";
import { triggerText } from "./format";
import { tokenHref } from "../../lib/tokenHref";
import { WALLETS_EVENT, cachedWallets } from "../../lib/vault/client";
import {
  OPEN_STATUSES, ORDER_KIND_LABEL, mergeOrders, ordersApi,
  type Order, type OrderStatus,
} from "../../lib/automation/client";
import s from "./automation.module.css";

const STATUS_TEXT: Record<OrderStatus, string> = {
  active: "Armed",
  triggered: "Firing",
  sending: "Sending",
  filled: "Filled",
  failed: "Failed",
  cancelled: "Cancelled",
  unknown: "Check tx",
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`${s.badge} ${s[`b_${status}`] ?? ""}`}>{STATUS_TEXT[status]}</span>;
}


function sizeText(o: Order): string {
  if (o.amountRaw) {
    const d = isEvmChain(o.chain) ? 18 : 9;
    const n = Number(BigInt(o.amountRaw)) / 10 ** d;
    return `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${CHAINS[o.chain]?.symbol ?? ""}`;
  }
  return `${o.share}% of position`;
}

function useWalletNames(): (id: string) => string {
  const [list, setList] = useState(cachedWallets);
  useEffect(() => {
    const on = () => setList(cachedWallets());
    window.addEventListener(WALLETS_EVENT, on);
    return () => window.removeEventListener(WALLETS_EVENT, on);
  }, []);
  return (id) => {
    const w = list.find((x) => x.id === id);
    return w ? w.label || shortAddr(w.address) : "removed";
  };
}

const ago = (t: number) => {
  const s2 = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s2 < 60) return `${s2}s`;
  if (s2 < 3600) return `${Math.round(s2 / 60)}m`;
  if (s2 < 86400) return `${Math.round(s2 / 3600)}h`;
  return `${Math.round(s2 / 86400)}d`;
};

export function OrdersTable({ orders, view, chain }: { orders: Order[]; view: "open" | "history"; chain: ChainId | "all" }) {
  const { navigate } = useClientNav();
  const walletName = useWalletNames();
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(
    () => orders.filter((o) => (view === "open") === OPEN_STATUSES.includes(o.status) && (chain === "all" || o.chain === chain)),
    [orders, view, chain],
  );

  const act = (p: Promise<{ order?: Order }>) =>
    p.then((r) => { if (r.order) mergeOrders([r.order]); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : String(e)));

  if (!rows.length) {
    return <div className={s.empty}>{view === "open" ? "No open orders. Place one from a token's trading panel: Limit or TP/SL." : "No finished orders yet."}</div>;
  }
  return (
    <>
      {error ? <div className={s.error} role="alert" style={{ padding: "8px 12px" }}>{error}</div> : null}
      <table className={s.table}>
        <thead>
          <tr>
            <th>Token</th><th>Order</th><th>Trigger</th><th>Size</th><th>Wallet</th><th>Status</th><th>Tx</th><th>Age</th><th />
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => {
            const tx = o.fill?.id ?? o.tx?.id ?? null;
            return (
              <tr key={o.id}>
                <td data-th="Token">
                  <span className={s.tokenCell}>
                    <ChainIcon id={o.chain} size={14} />
                    <a href={withBasePath(tokenHref(o.token, o.chain))} onClick={(e) => { e.preventDefault(); navigate(tokenHref(o.token, o.chain)); }}>
                      {o.symbol || shortAddr(o.token)}
                    </a>
                  </span>
                </td>
                <td data-th="Order">{ORDER_KIND_LABEL[o.kind]}</td>
                <td data-th="Trigger" className={s.mono}>{triggerText(o)}</td>
                <td data-th="Size">{sizeText(o)}</td>
                <td data-th="Wallet">{walletName(o.walletId)}</td>
                <td data-th="Status">
                  <span title={o.error ?? undefined} style={{ display: "inline-flex", flexDirection: "column", gap: 2, alignItems: "flex-end" }}>
                    <OrderStatusBadge status={o.status} />
                    {o.error ? <span className={s.small} style={{ maxWidth: 220, textAlign: "right" }}>{o.error}</span> : null}
                    {o.status === "active" && o.attempts > 0 ? <span className={s.small}>try {o.attempts + 1} of 3</span> : null}
                  </span>
                </td>
                <td data-th="Tx">
                  {tx ? <a className={s.link} href={explorerTxUrl(tx, o.chain)} target="_blank" rel="noreferrer">{shortAddr(tx, 5)} ↗</a> : "–"}
                </td>
                <td data-th="Age">{ago(o.createdAt)}</td>
                <td data-th="">
                  <span className={s.actions}>
                    {o.status === "active" || o.status === "triggered" ? (
                      <button type="button" className={s.btnGhost} onClick={() => act(ordersApi.cancel(o.id))}>Cancel</button>
                    ) : null}
                    {o.status === "failed" || o.status === "cancelled" ? (
                      <button type="button" className={s.btnGhost} onClick={() => act(ordersApi.rearm(o.id))}>Arm again</button>
                    ) : null}
                    {o.status === "unknown" ? (
                      <button type="button" className={s.btnGhost} onClick={() => {
                        if (window.confirm("Check the explorer first: if that transaction landed, arming again would trade a second time. Arm it again?")) {
                          act(ordersApi.rearm(o.id, true));
                        }
                      }}>Arm again…</button>
                    ) : null}
                    {view === "history" ? (
                      <button type="button" className={s.btnGhost} onClick={() => act(ordersApi.remove(o.id).then(() => ({})))}>Remove</button>
                    ) : null}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
