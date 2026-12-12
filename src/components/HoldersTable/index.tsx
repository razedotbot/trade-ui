"use client";
import React from "react";
import { useHolders } from "../../hooks/useHolders";
import { useTokenInfo } from "../../hooks/useTokenInfo";
import { useSelectedToken } from "../../contexts/SelectedTokenContext";
import { fmtNum, fmtUsd } from "../../lib/format";
import { SolSymbol } from "../atoms";
import type { Holder } from "../../types";
import { RankCell, styles, WalletCell, WalletTable } from "../WalletTable";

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
  const barColor =
    pct > 10 ? "var(--sell)" : pct > 5 ? "var(--warn)" : "var(--accent)";

  const buySol    = holder.buySol    ?? 0;
  const sellSol   = holder.sellSol   ?? 0;
  const buyCount  = holder.buyCount  ?? 0;
  const sellCount = holder.sellCount ?? 0;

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

      <td data-label="Bought" className={styles.tdRight}>
        <div className={styles.stack}>
          <span className={styles.primary}>
            {buySol > 0 ? (
              <><span className={styles.sol}><SolSymbol size={10} /></span>{buySol.toFixed(2)}</>
            ) : (
              <span className={styles.dim}>–</span>
            )}
          </span>
          {buyCount > 0 && (
            <span className={styles.sub}>
              <span className={styles.buyCount}>{buyCount}</span> buys
            </span>
          )}
        </div>
      </td>

      <td data-label="Sold" className={styles.tdRight}>
        <div className={styles.stack}>
          <span className={styles.primary}>
            {sellSol > 0 ? (
              <><span className={styles.sol}><SolSymbol size={10} /></span>{sellSol.toFixed(2)}</>
            ) : (
              <span className={styles.dim}>–</span>
            )}
          </span>
          {sellCount > 0 && (
            <span className={styles.sub}>
              <span className={styles.sellCount}>{sellCount}</span> sells
            </span>
          )}
        </div>
      </td>

      <td data-label="U. PnL" className={`${styles.tdRight} ${pnlKnown ? (isProfit ? styles.profit : styles.loss) : styles.mono}`}>
        {pnlKnown ? `${isProfit ? "+" : "−"}${fmtUsd(Math.abs(pnlUsd))}` : <span className={styles.dim}>–</span>}
      </td>

      <td data-label="Held" className={styles.tdRight}>
        <div className={styles.stack}>
          <span className={styles.primary}>
            {currentValueUsd > 0 ? fmtUsd(currentValueUsd) : fmtNum(holder.amount)}
          </span>
          <div className={styles.pctWrap}>
            <div className={styles.pctBarBg}>
              <div
                className={styles.pctBar}
                style={{ width: `${Math.min(pct, 100)}%`, background: barColor }}
              />
            </div>
            <span className={styles.pctLabel} style={{ color: barColor }}>
              {pct.toFixed(2)}%
            </span>
          </div>
        </div>
      </td>
    </tr>
  );
});
