/** How orders and alerts write their values. */
import { fmtMcap, fmtPrice } from "../../lib/format";
import { firesBelow, type Order, type TriggerMetric } from "../../lib/automation/client";

/** A value typed in USD; tiny prices in full, without exponent. */
export const plain = (v: number) => v.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 5, maximumFractionDigits: 20 });

/** A trigger value in USD: market caps short, prices to five significant digits (tiny ones in full). */
export const usdText = (metric: TriggerMetric, v: number | null | undefined) =>
  v == null ? "–" : metric === "mcap" ? fmtMcap(v) : v >= 1 ? fmtPrice(v) : `$${plain(v)}`;

export function triggerText(o: Order): string {
  const v = o.trigger.metric === "mcap" ? `MC ${fmtMcap(o.trigger.value)}` : usdText("price", o.trigger.value);
  return `${firesBelow(o.kind) ? "≤" : "≥"} ${v}`;
}
