"use client";
import React from "react";
import { useTopTraders } from "../../hooks/useTopTraders";
import { useSelectedToken } from "../../contexts/SelectedTokenContext";
import { fmtNum } from "../../lib/format";
import { SolSymbol } from "../atoms";
import type { TopTrader } from "../../types";
import { RankCell, styles, WalletCell, WalletTable } from "../WalletTable";


interface Props {
  mint?: string | null;
  supply?: number;
  onAddressClick?: (address: string) => void;
}

export function TopTradersTable({
  mint: mintProp,
  // 0: not known (the share bar is hidden).
  supply = 0,
  onAddressClick,
}: Props) {
  const { selectedMint } = useSelectedToken();
  const mint = mintProp ?? selectedMint;
  const { traders, loading, error } = useTopTraders(mint);

  return (
    <WalletTable
      rows={traders}
      rowKey={(t) => t.trader}
      resetKey={mint}
      pnlLabel="R. PnL"
      wide
      loading={loading}
      error={error}
      emptyText={mint ? "No trader data yet" : "Select a token"}
      renderRow={(t, i) => (
        <TraderRow rank={i + 1} trader={t} supply={supply} onAddressClick={onAddressClick} />
      )}
    />
  );
}

const TraderRow = React.memo(function TraderRow({
  rank,
  trader,
  supply,
  onAddressClick,
}: {
  rank: number;
  trader: TopTrader;
  supply: number;
  onAddressClick?: (a: string) => void;
}) {

  const buySol        = trader.buySol        ?? 0;
  const sellSol       = trader.sellSol       ?? 0;
  const boughtTokens  = trader.boughtTokens  ?? 0;
  const soldTokens    = trader.soldTokens    ?? 0;
  const pnlSol        = trader.pnlSol        ?? (sellSol - buySol);
  // The API reports the balance held, not tokens bought and sold.
  const hasTokenData  = boughtTokens > 0 || soldTokens > 0 || trader.heldTokens != null;
  const hasSolData    = buySol > 0 || sellSol > 0;

  // API rows start from the balance held; live swaps add to it.
  const remainingTokens = Math.max(0, (trader.heldTokens ?? 0) + boughtTokens - soldTokens);
  const remainingPct    = supply > 0 && hasTokenData ? (remainingTokens / supply) * 100 : 0;
  const barColor        = remainingPct > 10 ? "var(--sell)" : remainingPct > 5 ? "var(--warn)" : "var(--accent)";

  const isProfit = pnlSol >= 0;

  return (
    <tr className={styles.row}>
      <RankCell rank={rank} />
      <WalletCell
        address={trader.trader}
        bundle={(trader.bundleTrades ?? 0) > 0}
        sniper={(trader.sniperTrades ?? 0) > 0}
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
          {trader.totalBuys > 0 && (
            <span className={styles.sub}>
              <span className={styles.buyCount}>{trader.totalBuys}</span> buys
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
          {trader.totalSells > 0 && (
            <span className={styles.sub}>
              <span className={styles.sellCount}>{trader.totalSells}</span> sells
            </span>
          )}
        </div>
      </td>

      <td data-label="R. PnL" className={`${styles.tdRight} ${hasSolData ? (isProfit ? styles.profit : styles.loss) : styles.mono}`}>
        {hasSolData
          ? <><span className={styles.sol}><SolSymbol size={10} /></span>{isProfit ? "+" : "−"}{Math.abs(pnlSol).toFixed(3)}</>
          : <span className={styles.dim}>–</span>
        }
      </td>

      <td data-label="Held" className={styles.tdRight}>
        <div className={styles.stack}>
          {!hasTokenData ? (
            <span className={styles.dim}>–</span>
          ) : remainingTokens >= 1 ? (
            <>
              <span className={styles.primary}>{fmtNum(remainingTokens)}</span>
              {supply > 0 && (
                <div className={styles.pctWrap}>
                  <div className={styles.pctBarBg}>
                    <div className={styles.pctBar} style={{ width: `${Math.min(remainingPct, 100)}%`, background: barColor }} />
                  </div>
                  <span className={styles.pctLabel} style={{ color: barColor }}>{remainingPct.toFixed(2)}%</span>
                </div>
              )}
            </>
          ) : (
            <span className={styles.sub}>exited</span>
          )}
        </div>
      </td>
    </tr>
  );
});
