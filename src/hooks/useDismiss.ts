"use client";
import { useEffect, useRef, type RefObject } from "react";

/** Closes something open on a click outside `refs`, or on Escape. */
export function useDismiss(open: boolean, close: () => void, ...refs: RefObject<HTMLElement | null>[]) {
  const latest = useRef({ close, refs });
  latest.current = { close, refs };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!latest.current.refs.some((r) => r.current?.contains(e.target as Node))) latest.current.close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") latest.current.close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
}
