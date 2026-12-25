"use client";
/** The table a token's holders and its top traders share: columns, loading
 *  rows, empty and error lines, and rows drawn 30 at a time as it scrolls. */
import React, { useEffect, useMemo, useState } from "react";
import { useInfiniteScroll } from "../../hooks/useInfiniteScroll";
import { useApp } from "../../contexts/AppContext";
import { WalletLabel } from "../../hooks/useWalletLabels";
import { useCopy } from "../../lib/clipboard";
import { Icon, SolSymbol, Tooltip } from "../atoms";
import styles from "./styles.module.css";

export { styles };

const CHUNK = 30;
const COLUMNS = 6;

export function WalletTable<Row>({
  rows, rowKey, renderRow, pnlLabel, loading, error, emptyText, wide, resetKey,
}: {
  rows: Row[];
  /** the token: another one starts the table from the top */
  resetKey: string | null;
  rowKey: (row: Row) => string;
  renderRow: (row: Row, index: number) => React.ReactNode;
  /** the PnL column's title ("U. PnL", "R. PnL") */
  pnlLabel: string;
  loading: boolean;
  error: string | null;
  emptyText: string;
  wide?: boolean;
}) {
  const [visible, setVisible] = useState(CHUNK);
  useEffect(() => { setVisible(CHUNK); }, [resetKey]);

  const sliced = useMemo(() => rows.slice(0, visible), [rows, visible]);
  const hasMore = visible < rows.length;
  const { sentinelRef, rootRef } = useInfiniteScroll<HTMLTableRowElement, HTMLDivElement>(
    () => setVisible((v) => Math.min(v + CHUNK, rows.length)),
    hasMore && !loading,
  );

  return (
    <div className={styles.container}>
      <div className={styles.tableWrap} ref={rootRef}>
        <table className={`${styles.table} ${wide ? styles.wide : ""} table-cards`}>
          <colgroup>
            <col className={styles.cRank} />
            <col className={styles.cWallet} />
            <col className={styles.cNum} />
            <col className={styles.cNum} />
            <col className={styles.cPnl} />
            <col className={styles.cHeld} />
          </colgroup>
          <thead>
            <tr>
              <th className={styles.thLeft}>#</th>
              <th className={styles.thLeft}>Wallet</th>
              <th className={styles.thRight}>Bought</th>
              <th className={styles.thRight}>Sold</th>
              <th className={styles.thRight}>{pnlLabel}</th>
              <th className={styles.thRight}>Held</th>
            </tr>
          </thead>
          <tbody>
            {error && <tr><td colSpan={COLUMNS} className={styles.error}>{error}</td></tr>}
            {loading && Array.from({ length: 12 }).map((_, i) => (
              <tr key={i} className={styles.skRow}>
                {Array.from({ length: COLUMNS }).map((__, j) => (
                  <td key={j}><div className="skeleton" style={{ height: 12, borderRadius: 3 }} /></td>
                ))}
              </tr>
            ))}
            {!loading && rows.length === 0 && !error && (
              <tr>
                <td colSpan={COLUMNS} className={styles.empty}>
                  <span className={styles.emptyIcon}>{Icon.chart(20)}</span>
                  {emptyText}
                </td>
              </tr>
            )}
            {sliced.map((row, i) => (
              <React.Fragment key={rowKey(row)}>{renderRow(row, i)}</React.Fragment>
            ))}
            {hasMore && (
              <tr ref={sentinelRef}>
                <td colSpan={COLUMNS} className={styles.sentinel} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The rank cell: the first three stand out. */
export function RankCell({ rank }: { rank: number }) {
  const cls = rank === 1 ? styles.rankTop : rank <= 3 ? styles.rankHigh : "";
  return <td data-label="#" className={`${styles.rank} ${cls}`}>#{rank}</td>;
}

/** The wallet cell: its label (opens the wallet), what kind of holder it is,
 *  bundle and sniper flags, and filter / copy / open on hover. */
export function WalletCell({
  address, tag, bundle, sniper, onAddressClick,
}: {
  address: string;
  /** what a holder that is not a person is (LP, Curve, …) */
  tag?: string;
  bundle: boolean;
  sniper: boolean;
  onAddressClick?: (address: string) => void;
}) {
  const { openWalletModal } = useApp();
  const [copied, copy] = useCopy();
  return (
    <td data-label="Wallet" className={styles.tdLeft}>
      <div className={styles.walletRow}>
        <Tooltip content={`Open wallet ${address}`} mono>
          <button
            type="button"
            className={`${styles.addrText} ${styles.addrBtn}`}
            onClick={() => openWalletModal(address)}
          >
            <WalletLabel address={address} chars={4} />
          </button>
        </Tooltip>
        <span className={styles.walletFlags}>
          {tag && <span className={styles.lpTag}>{tag}</span>}
          {bundle && (
            <Tooltip content="Bundler">
              <span className={styles.flag}>{Icon.bundle(11)}</span>
            </Tooltip>
          )}
          {sniper && (
            <Tooltip content="Sniper">
              <span className={`${styles.flag} ${styles.flagSniper}`}>{Icon.sniper(11)}</span>
            </Tooltip>
          )}
        </span>
        <span className={`${styles.rowActions} row-actions-hover`}>
          {onAddressClick && (
            <Tooltip content="Filter trades by this wallet">
              <button className={styles.iconBtn} onClick={() => onAddressClick(address)}>
                {Icon.filter(11)}
              </button>
            </Tooltip>
          )}
          <Tooltip content={copied ? "Copied" : "Copy address"}>
            <button className={styles.iconBtn} onClick={() => void copy(address)}>
              {copied ? Icon.check(11) : Icon.copy(11)}
            </button>
          </Tooltip>
          <Tooltip content="Open wallet details">
            <button type="button" className={styles.iconBtn} onClick={() => openWalletModal(address)}>
              {Icon.ext(10)}
            </button>
          </Tooltip>
        </span>
      </div>
    </td>
  );
}

/** What a wallet put in or took out, in the chain's coin, and in how many trades. */
export function FlowCell({ side, amount, count }: { side: "buy" | "sell"; amount: number; count: number }) {
  return (
    <td data-label={side === "buy" ? "Bought" : "Sold"} className={styles.tdRight}>
      <div className={styles.stack}>
        <span className={styles.primary}>
          {amount > 0 ? (
            <><span className={styles.sol}><SolSymbol size={10} /></span>{amount.toFixed(2)}</>
          ) : (
            <span className={styles.dim}>–</span>
          )}
        </span>
        {count > 0 && (
          <span className={styles.sub}>
            <span className={side === "buy" ? styles.buyCount : styles.sellCount}>{count}</span> {side}s
          </span>
        )}
      </div>
    </td>
  );
}

/** A share of the supply, as a bar and a number: over 5% stands out, over 10% warns. */
export function SupplyShare({ pct }: { pct: number }) {
  const color = pct > 10 ? "var(--sell)" : pct > 5 ? "var(--warn)" : "var(--accent)";
  return (
    <div className={styles.pctWrap}>
      <div className={styles.pctBarBg}>
        <div className={styles.pctBar} style={{ width: `${Math.min(pct, 100)}%`, background: color }} />
      </div>
      <span className={styles.pctLabel} style={{ color }}>{pct.toFixed(2)}%</span>
    </div>
  );
}
