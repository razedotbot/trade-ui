"use client";
/**
 * The browser's side of the orders, alerts and tracked wallets that this
 * Trade UI's server keeps (server/automation.mjs, server/orders/).
 *
 * The orders run on the server, with the vault's keys: the browser only
 * places, cancels and shows them. One server-sent event stream
 * (`/api/automation/events`) keeps every screen current; no polling.
 */
import { useSyncExternalStore } from "react";
import { withBasePath } from "../basePath";
import type { ChainId } from "../chains";
import { request } from "../vault/client";

export type OrderKind = "limit_buy" | "limit_sell" | "take_profit" | "stop_loss";
export type TriggerMetric = "price" | "mcap";
export type OrderStatus = "active" | "triggered" | "sending" | "filled" | "failed" | "cancelled" | "unknown";

export interface Order {
  id: string;
  kind: OrderKind;
  chain: ChainId;
  token: string;
  symbol: string | null;
  walletId: string;
  groupId: string | null;
  trigger: { metric: TriggerMetric; value: number };
  /** buys: raw units of the chain's coin */
  amountRaw?: string;
  /** sells: % of the position */
  share?: number;
  slippageBps: number;
  priorityFeeLamports: number | null;
  status: OrderStatus;
  attempts: number;
  retryAfter: number;
  hit: { value: number | null; priceUsd: number | null; marketCapUsd: number | null; at: number } | null;
  tx: OrderTx | null;
  fill: (OrderTx & { at: number; block?: number | null }) | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrderTx {
  id: string;
  approvals: string[];
  lastValidBlockHeight: number | null;
  sentAt: number;
  inAmount: string;
  outAmount: string;
  minOut: string;
  pct: number | null;
}

export interface OrderLeg {
  kind: OrderKind;
  metric: TriggerMetric;
  value: number;
  amountRaw?: string;
  share?: number;
}

export interface PlaceOrders {
  chain: ChainId;
  token: string;
  symbol?: string | null;
  walletIds: string[];
  slippageBps: number;
  priorityFeeLamports?: number | null;
  legs: OrderLeg[];
}

export interface EngineStatus {
  running: boolean;
  /** the server's socket to the API's live channels */
  feed: "idle" | "connecting" | "live" | "down";
  watching: number;
  unlocked: boolean;
}

export interface Alert {
  id: string;
  chain: ChainId;
  token: string;
  symbol: string | null;
  name: string | null;
  image: string | null;
  metric: TriggerMetric;
  op: "above" | "below";
  value: number;
  status: "active" | "fired";
  createdAt: number;
  firedAt: number | null;
  firedValue: number | null;
}

export interface TrackedWallet {
  id: string;
  family: "sol" | "evm";
  address: string;
  chains: ChainId[];
  label: string | null;
  createdAt: number;
}

export const ORDER_KIND_LABEL: Record<OrderKind, string> = {
  limit_buy: "Limit buy",
  limit_sell: "Limit sell",
  take_profit: "Take profit",
  stop_loss: "Stop loss",
};

export const OPEN_STATUSES: readonly OrderStatus[] = ["active", "triggered", "sending"];

/** Which way an order's trigger fires (server/orders/model.mjs `direction`). */
export const firesBelow = (kind: OrderKind) => kind === "limit_buy" || kind === "stop_loss";

export const ordersApi = {
  place: (body: PlaceOrders) => request<{ orders: Order[] }>("POST", "/api/orders", body),
  cancel: (id: string) => request<{ order: Order }>("POST", `/api/orders/${id}/cancel`),
  rearm: (id: string, confirmUnknown = false) => request<{ order: Order }>("POST", `/api/orders/${id}/rearm`, { confirmUnknown }),
  remove: (id: string) => request<{ ok: true }>("POST", `/api/orders/${id}/delete`),
};

export const alertsApi = {
  create: (body: Pick<Alert, "chain" | "token" | "metric" | "op" | "value"> & Partial<Pick<Alert, "symbol" | "name" | "image">>) =>
    request<{ alert: Alert }>("POST", "/api/alerts", body),
  rearm: (id: string) => request<{ ok: true }>("POST", `/api/alerts/${id}/rearm`),
  remove: (id: string) => request<{ ok: true }>("POST", `/api/alerts/${id}/delete`),
};

export const trackedApi = {
  list: () => request<{ tracked: TrackedWallet[] }>("GET", "/api/tracked"),
  add: (body: { address: string; chains: ChainId[]; label?: string | null }) => request<{ tracked: TrackedWallet }>("POST", "/api/tracked", body),
  update: (id: string, body: { label?: string | null; chains?: ChainId[] }) => request<{ tracked: TrackedWallet }>("PATCH", `/api/tracked/${id}`, body),
  remove: (id: string) => request<{ ok: true }>("POST", `/api/tracked/${id}/delete`),
};

// ── the live store ──────────────────────────────────────────────────────

interface Snapshot {
  orders: Order[];
  alerts: Alert[];
  status: EngineStatus | null;
  /** false until the first event arrived */
  ready: boolean;
}

let state: Snapshot = { orders: [], alerts: [], status: null, ready: false };
const listeners = new Set<() => void>();
const firedListeners = new Set<(a: Alert) => void>();
let source: EventSource | null = null;

function set(patch: Partial<Snapshot>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function open() {
  if (source || typeof window === "undefined") return;
  const es = new EventSource(withBasePath("/api/automation/events"));
  source = es;
  const parse = (ev: MessageEvent) => {
    try {
      return JSON.parse(String(ev.data));
    } catch {
      return null;
    }
  };
  es.addEventListener("orders", (ev) => {
    const d = parse(ev as MessageEvent);
    if (d) set({ orders: d.orders ?? [], status: d.status ?? state.status, ready: true });
  });
  es.addEventListener("alerts", (ev) => {
    const d = parse(ev as MessageEvent);
    if (d) set({ alerts: d.alerts ?? [] });
  });
  es.addEventListener("status", (ev) => {
    const d = parse(ev as MessageEvent);
    if (d) set({ status: d });
  });
  es.addEventListener("alert", (ev) => {
    const d = parse(ev as MessageEvent) as Alert | null;
    if (d) for (const l of firedListeners) l(d);
  });
  // EventSource reconnects by itself; a lock closes the stream on the server
  // and the lock screen takes over.
}

function subscribe(l: () => void) {
  listeners.add(l);
  open();
  return () => {
    listeners.delete(l);
  };
}

const getSnapshot = () => state;
const serverSnapshot: Snapshot = { orders: [], alerts: [], status: null, ready: false };

/** Orders, alerts and the engine's state, live. */
export function useAutomation(): Snapshot {
  return useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot);
}

/** Calls `fn` for each alert that fires while this page is open. */
export function onAlertFired(fn: (a: Alert) => void): () => void {
  firedListeners.add(fn);
  open();
  return () => {
    firedListeners.delete(fn);
  };
}

/** Optimistic local update after a write (the stream confirms it). */
export function mergeOrders(changed: Order[]) {
  const by = new Map(state.orders.map((o) => [o.id, o]));
  for (const o of changed) by.set(o.id, o);
  set({ orders: [...by.values()].sort((a, b) => b.createdAt - a.createdAt) });
}
