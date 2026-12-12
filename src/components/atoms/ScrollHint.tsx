"use client";
/** A horizontal strip that scrolls (the top bar's navigation, the token's
 *  stats): which way it can still scroll, and the arrows that scroll it. */
import React, { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

/** Attach `ref` to the scroller; the hints follow its scroll and size, and
 *  are measured again when `deps` change. */
export function useScrollHints(deps: DependencyList) {
  const ref = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setCanScrollLeft(scrollLeft > 1);
    setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 1);
  }, []);

  const scrollBy = useCallback((delta: number) => {
    ref.current?.scrollBy({ left: delta, behavior: "smooth" });
  }, []);

  useEffect(() => {
    update();
    const el = ref.current;
    if (!el) return;
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, ...deps]);

  return { ref, canScrollLeft, canScrollRight, scrollBy, update };
}

/** The arrow over one edge of the strip, fading into the background. */
export function ScrollHint({
  side,
  what,
  width = 24,
  onClick,
}: {
  side: "left" | "right";
  /** what scrolls, for the label ("stats", "navigation") */
  what: string;
  width?: number;
  onClick: () => void;
}) {
  const isLeft = side === "left";
  return (
    <button
      type="button"
      aria-label={`Scroll ${what} ${side}`}
      onClick={onClick}
      style={{
        position: "absolute",
        [side]: 0,
        top: 0,
        bottom: 0,
        width,
        zIndex: 2,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        background: `linear-gradient(to ${isLeft ? "left" : "right"}, transparent, var(--ink-1) 62%)`,
        border: 0,
        cursor: "pointer",
        color: "var(--paper-3)",
        fontSize: 16,
        lineHeight: 1,
      }}
    >
      {isLeft ? "‹" : "›"}
    </button>
  );
}
