"use client";
/**
 * Limit and TP/SL orders for the token page's trading panel. Placed on this
 * Trade UI's server (server/orders/), one order per active wallet, fired by
 * the API's live price or market cap.
 */
import { demoBlocked, isDemo } from "../../lib/demo";
import React, { useMemo, useState } from "react";
import { useUserWallets } from "../../hooks/useUserWallets";
import { useTradeSettings } from "../../hooks/useWalletTrade";
import { useApp } from "../../contexts/AppContext";
import { getActiveChain, isEvmChain, nativeSymbol } from "../../lib/chains";
import { fmtMcap } from "../../lib/format";
import { uiToRaw } from "../../lib/swap/plan";
import {
  OPEN_STATUSES, ORDER_KIND_LABEL, firesBelow, mergeOrders, ordersApi, useAutomation,
  type OrderLeg, type TriggerMetric,
} from "../../lib/automation/client";
import { EngineNotice } from "./EngineNotice";
import { OrderStatusBadge } from "./OrdersTable";
import { plain, triggerText, usdText } from "./format";
import s from "./automation.module.css";

interface Props {
  mint: string;
  mode: "limit" | "tpsl";
  side: "buy" | "sell";
  symbol?: string | null;
  priceUsd?: number | null;
  marketCapUsd?: number | null;
}

interface Level { id: number; kind: "take_profit" | "stop_loss"; pct: string; share: string }


/** "12.5" → 12.5, anything else → null. */
const numOf = (t: string) => {
  const n = Number(t);
  return t.trim() !== "" && Number.isFinite(n) ? n : null;
};


export function OrderPanel({ mint, mode, side, symbol, priceUsd, marketCapUsd }: Props) {
  const chain = getActiveChain();
  const nat = nativeSymbol(chain);
  const decimals = isEvmChain(chain) ? 18 : 9;
  const { activeWallets } = useUserWallets();
  const settings = useTradeSettings();
  const { pushToast } = useApp();
  const { orders } = useAutomation();

  const [metric, setMetric] = useState<TriggerMetric>("price");
  const [target, setTarget] = useState("");
  const [amount, setAmount] = useState("");
  const [share, setShare] = useState("100");
  const [slipPct, setSlipPct] = useState(() => String(Math.max(1, settings.slippageBps) / 100));
  const [levels, setLevels] = useState<Level[]>([
    { id: 1, kind: "take_profit", pct: "100", share: "50" },
    { id: 2, kind: "stop_loss", pct: "-50", share: "100" },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const now = metric === "mcap" ? marketCapUsd ?? null : priceUsd ?? null;
  const ratio = priceUsd && marketCapUsd ? marketCapUsd / priceUsd : null;
  const kind = side === "buy" ? "limit_buy" : "limit_sell";
  const targetNum = numOf(target);
  const firesNow = mode === "limit" && targetNum != null && now != null
    && (firesBelow(kind) ? now <= targetNum : now >= targetNum);
  const other = targetNum != null && ratio
    ? metric === "price" ? `≈ MC ${fmtMcap(targetNum * ratio)}` : `≈ ${usdText("price", targetNum / ratio)}`
    : null;

  const openHere = useMemo(
    () => orders.filter((o) => o.token.toLowerCase() === mint.toLowerCase() && o.chain === chain && OPEN_STATUSES.includes(o.status)),
    [orders, mint, chain],
  );

  const setFromPct = (pct: number) => {
    if (now == null) return;
    setTarget(plain(now * (1 + pct / 100)));
  };

  const slippageBps = Math.round((numOf(slipPct) ?? 0) * 100);

  async function place() {
    setError(null);
    if (isDemo()) {
      demoBlocked("To place orders");
      return;
    }
    if (!activeWallets.length) {
      setError("Pick the wallets that trade in the top bar first");
      return;
    }
    let legs: OrderLeg[] = [];
    try {
      if (mode === "limit") {
        if (targetNum == null || targetNum <= 0) throw new Error(`Enter the ${metric === "mcap" ? "market cap" : "price"} that fires it`);
        if (side === "buy") {
          const a = numOf(amount);
          if (a == null || a <= 0) throw new Error(`Enter how much ${nat} to spend`);
          const raw = uiToRaw(a, decimals);
          if (raw <= 0n) throw new Error("Amount too small");
          legs = [{ kind, metric, value: targetNum, amountRaw: raw.toString() }];
        } else {
          const sh = numOf(share);
          if (sh == null || sh <= 0 || sh > 100) throw new Error("Sell between 0 and 100% of the position");
          legs = [{ kind, metric, value: targetNum, share: sh }];
        }
      } else {
        if (now == null) throw new Error(`No live ${metric === "mcap" ? "market cap" : "price"} for this token yet`);
        if (!levels.length) throw new Error("Add a take-profit or a stop-loss");
        legs = levels.map((l) => {
          const pct = numOf(l.pct);
          const sh = numOf(l.share);
          if (pct == null || (l.kind === "take_profit" ? pct <= 0 : pct >= 0 || pct <= -100)) {
            throw new Error(l.kind === "take_profit" ? "A take-profit is above today's value (+%)" : "A stop-loss is below today's value (−%, above −100)");
          }
          if (sh == null || sh <= 0 || sh > 100) throw new Error("Each level sells between 0 and 100% of the position");
          return { kind: l.kind, metric, value: now * (1 + pct / 100), share: sh };
        });
      }
      if (!(slippageBps >= 1 && slippageBps <= 10_000)) throw new Error("Slippage between 0.01% and 100%");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setBusy(true);
    try {
      const fee = settings.transactionsFeeLamports;
      const out = await ordersApi.place({
        chain, token: mint, symbol: symbol ?? null,
        walletIds: activeWallets.map((w) => w.id),
        slippageBps,
        priorityFeeLamports: chain === "sol" && Number.isInteger(fee) && fee >= 0 ? fee : null,
        legs,
      });
      mergeOrders(out.orders);
      pushToast({
        title: "ORDER PLACED",
        body: `${out.orders.length} order${out.orders.length === 1 ? "" : "s"} on ${activeWallets.length} wallet${activeWallets.length === 1 ? "" : "s"}`,
        tone: "success",
      });
      if (mode === "limit") setTarget("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const metricSwitch = (
    <div className={s.spread}>
      <span className={s.label}>Trigger</span>
      <div className={s.seg} role="tablist" aria-label="Trigger on">
        <button type="button" data-on={metric === "price"} onClick={() => setMetric("price")}>Price</button>
        <button type="button" data-on={metric === "mcap"} onClick={() => setMetric("mcap")}>Market cap</button>
      </div>
    </div>
  );

  return (
    <div className={s.panel}>
      {metricSwitch}
      <div className={s.spread}>
        <span className={s.muted}>Now</span>
        <span className={s.mono} style={{ color: "var(--paper)" }}>{usdText(metric, now)}</span>
      </div>

      {mode === "limit" ? (
        <>
          <div className={s.field}>
            <span className={s.label}>{side === "buy" ? "Buy at" : "Sell at"}</span>
            <input aria-label="Trigger value in USD" inputMode="decimal" placeholder="0.0" value={target}
              onChange={(e) => setTarget(e.target.value.replace(/[^0-9.]/g, ""))} />
            <span className={s.unit}>USD</span>
          </div>
          <div className={s.rowWrap}>
            {(side === "buy" ? [-10, -25, -50, -75] : [25, 50, 100, 200]).map((p) => (
              <button key={p} type="button" className={s.chip} onClick={() => setFromPct(p)} disabled={now == null}>
                {p > 0 ? "+" : ""}{p}%
              </button>
            ))}
            {other ? <span className={s.small}>{other}</span> : null}
          </div>
          {firesNow ? (
            <div className={s.error}>
              {side === "buy" ? "Already at or below this value" : "Already at or above this value"}: it fires on the next trade.
            </div>
          ) : null}
          {side === "buy" ? (
            <div className={s.field}>
              <span className={s.label}>Spend</span>
              <input aria-label={`Amount of ${nat} to spend`} inputMode="decimal" placeholder="0.0" value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
              <span className={s.unit}>{nat}</span>
            </div>
          ) : (
            <>
              <div className={s.field}>
                <span className={s.label}>Sell</span>
                <input aria-label="Share of the position to sell" inputMode="decimal" value={share}
                  onChange={(e) => setShare(e.target.value.replace(/[^0-9.]/g, ""))} />
                <span className={s.unit}>% of position</span>
              </div>
              <div className={s.rowWrap}>
                {[25, 50, 75, 100].map((p) => (
                  <button key={p} type="button" className={s.chip} onClick={() => setShare(String(p))}>{p}%</button>
                ))}
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className={s.levels}>
            {levels.map((l) => (
              <div key={l.id} className={s.level}>
                <span className={`${s.levelKind} ${l.kind === "take_profit" ? s.tp : s.sl}`}>{l.kind === "take_profit" ? "TP" : "SL"}</span>
                <div className={s.field} style={{ padding: "6px 8px" }}>
                  <input aria-label={`${ORDER_KIND_LABEL[l.kind]} change from now`} inputMode="decimal" value={l.pct}
                    onChange={(e) => setLevels((ls) => ls.map((x) => x.id === l.id ? { ...x, pct: e.target.value.replace(/[^0-9.-]/g, "") } : x))} />
                  <span className={s.unit}>%</span>
                </div>
                <div className={s.field} style={{ padding: "6px 8px" }}>
                  <input aria-label="Share of the position" inputMode="decimal" value={l.share}
                    onChange={(e) => setLevels((ls) => ls.map((x) => x.id === l.id ? { ...x, share: e.target.value.replace(/[^0-9.]/g, "") } : x))} />
                  <span className={s.unit}>sell %</span>
                </div>
                <button type="button" className={s.x} aria-label="Remove this level"
                  onClick={() => setLevels((ls) => ls.filter((x) => x.id !== l.id))}>×</button>
              </div>
            ))}
          </div>
          <div className={s.rowWrap}>
            <button type="button" className={s.chip} disabled={levels.length >= 10}
              onClick={() => setLevels((ls) => [...ls, { id: Date.now(), kind: "take_profit", pct: "200", share: "50" }])}>+ Take profit</button>
            <button type="button" className={s.chip} disabled={levels.length >= 10}
              onClick={() => setLevels((ls) => [...ls, { id: Date.now(), kind: "stop_loss", pct: "-30", share: "100" }])}>+ Stop loss</button>
          </div>
          <div className={s.small}>
            Shares are of the whole position: 50% then 50% sells half, then the rest. Once it is all sold, the other levels
            are cancelled.{now != null && levels[0] && numOf(levels[0].pct) != null
              ? ` First level at ${usdText(metric, now * (1 + (numOf(levels[0].pct) ?? 0) / 100))}.` : ""}
          </div>
        </>
      )}

      <div className={s.field}>
        <span className={s.label}>Slippage</span>
        <input aria-label="Slippage in percent" inputMode="decimal" value={slipPct}
          onChange={(e) => setSlipPct(e.target.value.replace(/[^0-9.]/g, ""))} />
        <span className={s.unit}>%</span>
      </div>

      {error ? <div className={s.error} role="alert">{error}</div> : null}
      <button type="button" disabled={busy || !mint}
        className={`${s.btn} ${mode === "limit" && side === "buy" ? s.btnBuy : s.btnSell}`} onClick={place}>
        {busy ? "Placing…" : !activeWallets.length ? "Pick wallets in the top bar first" : mode === "limit"
          ? `Place limit ${side} · ${activeWallets.length} wallet${activeWallets.length === 1 ? "" : "s"}`
          : `Place TP/SL · ${activeWallets.length} wallet${activeWallets.length === 1 ? "" : "s"}`}
      </button>
      <EngineNotice compact />

      {openHere.length ? (
        <div className={s.levels}>
          <span className={s.label}>Open orders on this token</span>
          {openHere.slice(0, 12).map((o) => (
            <div key={o.id} className={s.spread} style={{ fontSize: 12 }}>
              <span className={s.trunc}>{ORDER_KIND_LABEL[o.kind]} · {triggerText(o)}</span>
              <span className={s.row}>
                <OrderStatusBadge status={o.status} />
                {o.status === "active" || o.status === "triggered" ? (
                  <button type="button" className={s.btnGhost} onClick={() => ordersApi.cancel(o.id).then((r) => mergeOrders([r.order])).catch((e) => setError(e.message))}>Cancel</button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
