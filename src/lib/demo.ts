/**
 * The public demo (the server's TRADE_UI_DEMO): live data on every screen,
 * nothing that trades, signs, holds a wallet, places an order or launches.
 * Set once from the auth status before the app mounts.
 */
let demo = false;

export const DEMO_EVENT = "trade-ui:demo";
/** Where the demo sends people: the app, and a key for it. */
export const DOWNLOAD_URL = "https://raze.bot/trade-ui";
export const KEY_URL = "https://raze.bot/keys";

export function setDemo(on: boolean): void {
  demo = on;
}

export function isDemo(): boolean {
  return demo;
}

/** Show the "this is the demo" invitation (what was tried, in a few words). */
export function demoBlocked(what?: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(DEMO_EVENT, { detail: what ?? null }));
}
