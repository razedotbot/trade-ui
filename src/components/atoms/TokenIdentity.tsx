"use client";
import React, { useEffect, useState } from "react";
import { useClientNav } from "../../components/shell/ClientPages";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { fetchTokenIdentity } from "../../api/metadata";
import { useApp } from "../../contexts/AppContext";
import { hideToken, unhideToken, useIsTokenHidden } from "../../lib/hiddenTokens";
import { useCopy } from "../../lib/clipboard";
import { addToWatchlist, removeFromWatchlist, useIsWatched } from "../../lib/watchlist";
import { shortAddr } from "../../lib/format";
import { tokenHref } from "../../lib/tokenHref";
import { Icon } from "./Icon";
import { TokenIcon } from "./TokenIcon";
import { Tooltip } from "./Tooltip";
import { TokenChartHover } from "./TokenChartHover";
import type { TokenEvent } from "../../types";

interface Props {
  mint: string;
  symbol?: string | null;
  name?: string | null;
  image?: string | null;
  size?: "xs" | "sm" | "md";
  showImage?: boolean;
  showCopy?: boolean;
  /** Hide-token button. Defaults on so every surface gets the affordance. */
  showHide?: boolean;
  /** Watchlist star toggle. Off by default; the token page turns it on. */
  showWatch?: boolean;
  compact?: boolean;
  onOpen?: (mint: string) => void;
  /** Hovering the identity opens the token's mini chart. */
  chart?: boolean;
  /** Read what the row lacks of the token's identity. Off for rows the API
   *  names in full (trades, created tokens): they show what they carry. */
  lookup?: boolean;
}

const SIZE = {
  xs: { icon: 20, primary: 11, secondary: 9, gap: 7 },
  sm: { icon: 24, primary: 12, secondary: 10, gap: 8 },
  md: { icon: 32, primary: 14, secondary: 11, gap: 10 },
};

export function TokenIdentity({
  mint,
  symbol,
  name,
  image,
  size = "sm",
  showImage = false,
  showCopy = true,
  showHide = true,
  showWatch = false,
  compact = false,
  onOpen,
  chart = false,
  lookup = true,
}: Props) {
  const { navigate } = useClientNav();
  const isPhone = useIsPhone();
  // On phones the icon column eats ~30px the text row badly needs at 360px, so
  // drop the avatar there and let the name/ticker reclaim the full width.
  const renderImage = showImage && !isPhone;
  const [copied, copyText] = useCopy(1100);
  const metrics = SIZE[size];

  const rowSymbol = symbol?.trim() || "";
  const rowName = name?.trim() || "";
  const lacks = lookup && !(rowSymbol && rowName && (image || !renderImage));
  const [read, setRead] = useState<TokenEvent | null>(null);
  useEffect(() => {
    setRead(null);
    if (!lacks) return;
    let cancelled = false;
    void fetchTokenIdentity(mint).then((t) => { if (!cancelled) setRead(t); });
    return () => { cancelled = true; };
  }, [mint, lacks]);

  const shownSymbol = rowSymbol || read?.symbol || "";
  const shownName = rowName || read?.name || "";
  const shownImage = image || read?.image || undefined;
  const primary = shownSymbol || shownName || shortAddr(mint, 4);
  const secondary = shownSymbol && shownName ? shownName : "";

  function open(e: React.MouseEvent) {
    e.stopPropagation();
    onOpen ? onOpen(mint) : navigate(tokenHref(mint));
  }

  function copy(e: React.MouseEvent) {
    e.stopPropagation();
    void copyText(mint);
  }

  // The trailing column holds the action buttons, in one inline-flex cell.
  const hasActions = showCopy || showHide || showWatch;
  const inner = (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: renderImage
          ? `${metrics.icon}px minmax(0, 1fr)${hasActions ? " auto" : ""}`
          : `minmax(0, 1fr)${hasActions ? " auto" : ""}`,
        alignItems: "center",
        gap: metrics.gap,
        minWidth: 0,
        width: compact ? "fit-content" : "100%",
        maxWidth: "100%",
      }}
    >
      {renderImage && (
        <Tooltip content={`Open ${primary}`}>
          <button
            type="button"
            onClick={open}
            style={{ display: "inline-flex", padding: 0 }}
          >
            <TokenIcon
              token={{ mint_address: mint, symbol: shownSymbol, image: shownImage }}
              size={metrics.icon}
            />
          </button>
        </Tooltip>
      )}

      <button
        type="button"
        onClick={open}
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 5,
          minWidth: 0,
          padding: 0,
          textAlign: "left",
          color: "var(--paper)",
          cursor: "pointer",
        }}
      >
        <span
          className="ellipsis"
          style={{
            // The symbol keeps its width while the name beside it gives way;
            // past the whole row it is cut with an ellipsis instead of
            // running under the actions.
            minWidth: 0,
            maxWidth: "100%",
            flexShrink: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            fontSize: metrics.primary,
            fontWeight: 600,
            fontFamily: "var(--font-ui)",
          }}
        >
          {primary}
        </span>
        {secondary && (
          <span
            className="mono ellipsis"
            style={{ minWidth: 0, flexShrink: 1, fontSize: metrics.secondary, color: "var(--paper-3)" }}
          >
            {secondary}
          </span>
        )}
      </button>

      {hasActions && (
        <span
          // Stop bubbling so action clicks never trigger the parent row's
          // onClick (e.g. opening a token route).
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 2,
            flexShrink: 0,
            marginLeft: "auto",
          }}
        >
          {showWatch && <WatchStarButton mint={mint} symbol={shownSymbol} name={shownName} image={shownImage} />}
          {showCopy && (
            <IconButton
              onClick={copy}
              title={copied ? "Copied" : "Copy mint"}
              ariaLabel={copied ? "Copied mint" : "Copy mint"}
              tone={copied ? "success" : "muted"}
            >
              {copied ? Icon.check(12) : Icon.copy(12)}
            </IconButton>
          )}
          {showHide && <HideTokenButton mint={mint} symbol={shownSymbol} name={shownName} />}
        </span>
      )}
    </div>
  );
  if (!chart) return inner;
  return (
    <TokenChartHover token={{ mint_address: mint, name: shownName, symbol: shownSymbol, image: shownImage, dex: "", created_at: "" }} block>
      {inner}
    </TokenChartHover>
  );
}

/* Small icon-button shared by the copy/hide actions inside TokenIdentity.
   Keeps both buttons visually identical (same size, hover treatment). */
function IconButton({
  onClick,
  title,
  ariaLabel,
  tone = "muted",
  children,
}: {
  onClick: (e: React.MouseEvent) => void;
  title: string;
  ariaLabel: string;
  tone?: "muted" | "success" | "danger";
  children: React.ReactNode;
}) {
  const colors =
    tone === "success"
      ? { fg: "var(--accent)", bg: "var(--accent-w)" }
      : tone === "danger"
        ? { fg: "var(--sell)", bg: "color-mix(in oklch, var(--sell) 14%, transparent)" }
        : { fg: "var(--paper-3)", bg: "transparent" };
  return (
    <Tooltip content={title}>
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className="tap-target"
      style={{
        width: 22,
        height: 22,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        color: colors.fg,
        background: colors.bg,
        flexShrink: 0,
        transition: "color 0.12s, background 0.12s",
      }}
      onMouseEnter={(e) => {
        if (tone === "muted") { e.currentTarget.style.background = "var(--ink-2)"; e.currentTarget.style.color = "var(--paper)"; }
      }}
      onMouseLeave={(e) => {
        if (tone === "muted") { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--paper-3)"; }
      }}
    >
      {children}
    </button>
    </Tooltip>
  );
}

/* ─────────────────────────────────────────────────────────────
   HideTokenButton — toggles the token in the global hidden
   registry. Sits next to the copy button so every token surface
   gets the affordance for free.
   ───────────────────────────────────────────────────────────── */

function HideTokenButton({
  mint,
  symbol,
  name,
}: {
  mint: string;
  symbol?: string;
  name?: string;
}) {
  const { pushToast } = useApp();
  const hidden = useIsTokenHidden(mint);

  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    const label = symbol || name || shortAddr(mint, 6);
    if (hidden) {
      unhideToken(mint);
      pushToast({ title: "TOKEN UNHIDDEN", body: label, tone: "default" });
    } else {
      hideToken(mint, { symbol, name });
      pushToast({ title: "TOKEN HIDDEN", body: label, tone: "default" });
    }
  }

  return (
    <IconButton
      onClick={toggle}
      title={hidden ? "Unhide token" : "Hide token from lists"}
      ariaLabel={hidden ? "Unhide token" : "Hide token"}
      tone={hidden ? "danger" : "muted"}
    >
      {hidden ? Icon.eye(12) : Icon.eyeOff(12)}
    </IconButton>
  );
}

/* ─────────────────────────────────────────────────────────────
   WatchStarButton — toggles the token in the watchlist. Gold
   filled star when watched; outline star (→ fills gold on hover)
   otherwise.
   ───────────────────────────────────────────────────────────── */

function WatchStarButton({
  mint,
  symbol,
  name,
  image,
}: {
  mint: string;
  symbol?: string;
  name?: string;
  image?: string;
}) {
  const { pushToast } = useApp();
  const [hover, setHover] = useState(false);
  const watched = useIsWatched(mint);

  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    const label = symbol || name || shortAddr(mint, 6);
    if (watched) {
      removeFromWatchlist(mint);
      pushToast({ title: "REMOVED FROM WATCHLIST", body: label, tone: "default" });
    } else {
      addToWatchlist({ mint_address: mint, name: name ?? "", symbol: symbol ?? "", dex: "", image: image ?? null, created_at: "" });
      pushToast({ title: "ADDED TO WATCHLIST", body: label, tone: "default" });
    }
  }

  // Filled gold when watched or on hover ("ri-star-fill on hover"); otherwise a
  // quiet outline star.
  const filled = watched || hover;
  return (
    <Tooltip content={watched ? "Remove from watchlist" : "Add to watchlist"}>
      <button
        type="button"
        onClick={toggle}
        aria-label={watched ? "Remove from watchlist" : "Add to watchlist"}
        aria-pressed={watched}
        className="tap-target"
        onMouseEnter={(e) => { setHover(true); e.currentTarget.style.background = "var(--ink-2)"; }}
        onMouseLeave={(e) => { setHover(false); e.currentTarget.style.background = "transparent"; }}
        style={{
          width: 22, height: 22,
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          borderRadius: 4, background: "transparent", border: 0,
          color: filled ? "#FACC15" : "var(--paper-3)",
          flexShrink: 0, cursor: "pointer",
          transition: "color 0.12s, background 0.12s",
        }}
      >
        {filled ? Icon.starFilled(13) : Icon.star(13)}
      </button>
    </Tooltip>
  );
}
