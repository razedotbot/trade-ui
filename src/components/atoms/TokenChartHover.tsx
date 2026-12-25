"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { TokenChartPopup } from "../TokenRow/TokenChartPopup";
import type { TokenEvent } from "../../types";

interface Props {
  token: TokenEvent;
  children: React.ReactNode;
  /** Render as display:block instead of inline-flex: for block-level children like TokenIdentity. */
  block?: boolean;
  /** What the vault holds of the token, shown in the popup. */
  holdingAmount?: number;
  holdingUsd?: number;
  /** Called as the popup opens and closes; must be the same function at every render. */
  onOpenChange?: (open: boolean) => void;
}

export function TokenChartHover({
  token,
  children,
  block = false,
  holdingAmount,
  holdingUsd,
  onOpenChange,
}: Props) {
  const anchorRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (openTimer.current) clearTimeout(openTimer.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open || !onOpenChange) return;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [open, onOpenChange]);

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  }, [cancelClose]);

  const onMouseEnter = useCallback(() => {
    cancelClose();
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => setOpen(true), 200);
  }, [cancelClose]);

  const onMouseLeave = useCallback(() => {
    if (openTimer.current) {
      clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    scheduleClose();
  }, [scheduleClose]);

  return (
    <>
      <span
        ref={(el) => { anchorRef.current = el; }}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        style={block ? { display: "block" } : { display: "inline-flex", alignItems: "center" }}
      >
        {children}
      </span>
      {open && token.mint_address && (
        <TokenChartPopup
          anchorRef={anchorRef}
          token={token}
          holdingAmount={holdingAmount}
          holdingUsd={holdingUsd}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        />
      )}
    </>
  );
}
