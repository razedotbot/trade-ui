"use client";

/**
 * /orders — the limit, take-profit and stop-loss orders this Trade UI's
 * server runs, live (server/orders/): open ones and their history, on every
 * chain or the open one; and the price and market-cap alerts (server/alerts.mjs).
 */
import React, { useState } from "react";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useChain } from "../../contexts/ChainContext";
import { CHAINS } from "../../lib/chains";
import { OPEN_STATUSES, useAutomation } from "../../lib/automation/client";
import { EngineNotice } from "../../components/automation/EngineNotice";
import { OrdersTable } from "../../components/automation/OrdersTable";
import { AlertsTable } from "../../components/automation/AlertsTable";
import s from "../../components/automation/automation.module.css";

export default function OrdersPage() {
  usePageTitle("Orders");
  const { chainId } = useChain();
  const { orders, alerts, ready } = useAutomation();
  const [view, setView] = useState<"open" | "history" | "alerts">("open");
  const [scope, setScope] = useState<"all" | "chain">("all");
  const open = orders.filter((o) => OPEN_STATUSES.includes(o.status)).length;

  return (
    <div className={s.page}>
      <div className={s.pageInner}>
        <div className={s.pageHead}>
          <h1 className={s.title}>Orders</h1>
          <div className={s.seg} role="tablist" aria-label="Chains">
            <button type="button" data-on={scope === "all"} onClick={() => setScope("all")}>All chains</button>
            <button type="button" data-on={scope === "chain"} onClick={() => setScope("chain")}>{CHAINS[chainId].name}</button>
          </div>
        </div>
        <EngineNotice />
        <div className={s.tabs} role="tablist">
          <button type="button" data-on={view === "open"} onClick={() => setView("open")}>Open{open ? ` (${open})` : ""}</button>
          <button type="button" data-on={view === "history"} onClick={() => setView("history")}>History</button>
          <button type="button" data-on={view === "alerts"} onClick={() => setView("alerts")}>Alerts{alerts.length ? ` (${alerts.length})` : ""}</button>
        </div>
        <div className={s.card}>
          {!ready ? <div className={s.empty}>Loading…</div>
            : view === "alerts" ? <AlertsTable alerts={alerts} chain={scope === "all" ? "all" : chainId} />
              : <OrdersTable orders={orders} view={view} chain={scope === "all" ? "all" : chainId} />}
        </div>
        <div className={s.small}>
          A trigger is the API&apos;s live price or market cap, pushed after every trade. When it fires, the server asks the router
          for a quote at that moment and trades it within the order&apos;s slippage: the fill can differ from the trigger. A swap
          is all or nothing: one that fails on chain or is refused before sending is tried again on the next trigger, up to
          three times, then the order is marked failed.
        </div>
      </div>
    </div>
  );
}
