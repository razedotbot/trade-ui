"use client";
import React from "react";
import { useHolders } from "../../hooks/useHolders";
import { useTokenInfo } from "../../hooks/useTokenInfo";
import { useSelectedToken } from "../../contexts/SelectedTokenContext";
import { fmtNum, fmtUsd } from "../../lib/format";
import type { Holder } from "../../types";
import { FlowCell, RankCell, styles, SupplyShare, WalletCell, WalletTable } from "../WalletTable";

/** What a holder that is not a person is (the API's `Holder.kind`). */
const KIND_TAG: Partial<Record<NonNullable<Holder["kind"]>, string>> = {
  pool: "LP",
  curve: "Curve",
  burn: "Burn",
  program: "Program",
  exchange: "Exchange",
};

interface Props {
  mint?: string | null;
  solPrice?: number;
  bundleSigners?: Set<string>;
  sniperSigners?: Set<string>;
  onAddressClick?: (address: string) => void;
}

export function HoldersTable({
  mint: mintProp,
  solPrice = 0,
  bundleSigners,
  sniperSigners,
  onAddressClick,
}: Props) {
  const { selectedMint } = useSelectedToken();
  const mint = mintProp ?? selectedMint;
  const { holders, loading, error } = useHolders(mint);
  const { info } = useTokenInfo(mint);
  const mcap      = info?.marketCap ?? 0;
  const lastPrice = info?.lastPrice ?? 0;

  return (
    <WalletTable
      rows={holders}
      rowKey={(h) => h.address}
      resetKey={mint}
      pnlLabel="U. PnL"
      loading={loading}
      error={error}
      emptyText={mint ? "No holder data yet" : "Select a token"}
      renderRow={(h) => (
        <HolderRow
          holder={h}
          mcap={mcap}
          lastPrice={lastPrice}
          solPrice={solPrice}
          isBundle={bundleSigners?.has(h.address) ?? false}
          isSniper={sniperSigners?.has(h.address) ?? false}
          onAddressClick={onAddressClick}
        />
      )}
    />
  );
}

const HolderRow = React.memo(function HolderRow({
  holder,
  mcap,
  lastPrice,
  solPrice,
  isBundle,
  isSniper,
  onAddressClick,
}: {
  holder: Holder;
  mcap: number;
  lastPrice: number;
  solPrice: number;
  isBundle: boolean;
  isSniper: boolean;
  onAddressClick?: (a: string) => void;
}) {
  const pct = holder.percentage ?? 0;
  const currentValueUsd =
    lastPrice > 0 && solPrice > 0
      ? holder.amount * lastPrice * solPrice
      : mcap > 0
      ? (mcap * pct) / 100
      : holder.valueUsd ?? 0;
  // The API's unrealized PnL for the holding (no per-holder cost basis here).
  const pnlUsd   = holder.unrealizedPnlUsd ?? 0;
  const pnlKnown = holder.unrealizedPnlUsd != null;

  const isProfit = pnlUsd >= 0;

  return (
    <tr className={styles.row}>
      <RankCell rank={holder.rank} />
      <WalletCell
        address={holder.address}
        tag={holder.kind ? KIND_TAG[holder.kind] : undefined}
        bundle={isBundle}
        sniper={isSniper}
        onAddressClick={onAddressClick}
      />

      <FlowCell side="buy" amount={holder.buySol ?? 0} count={holder.buyCount ?? 0} />
      <FlowCell side="sell" amount={holder.sellSol ?? 0} count={holder.sellCount ?? 0} />

      <td data-label="U. PnL" className={`${styles.tdRight} ${pnlKnown ? (isProfit ? styles.profit : styles.loss) : styles.mono}`}>
        {pnlKnown ? `${isProfit ? "+" : "−"}${fmtUsd(Math.abs(pnlUsd))}` : <span className={styles.dim}>–</span>}
      </td>

      <td data-label="Held" className={styles.tdRight}>
        <div className={styles.stack}>
          <span className={styles.primary}>
            {currentValueUsd > 0 ? fmtUsd(currentValueUsd) : fmtNum(holder.amount)}
          </span>
          <SupplyShare pct={pct} />
        </div>
      </td>
    </tr>
  );
});
