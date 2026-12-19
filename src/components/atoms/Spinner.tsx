/** The loading ring (the `spin` keyframes of globals.css). */
export function SpinnerIcon({ size = 20, color = "var(--paper-3)" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ animation: "spin 0.8s linear infinite" }}>
      <circle cx="12" cy="12" r="10" fill="none" stroke="var(--line)" strokeWidth="2" />
      <path d="M12 2 A10 10 0 0 1 22 12" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** A page or panel still loading: the ring in the middle of the space it fills. */
export function PageSpinner({ size = 20, minHeight = 0 }: { size?: number; minHeight?: number }) {
  return (
    <div style={{
      flex: 1, display: "flex", alignItems: "center", justifyContent: "center",
      minHeight, background: "var(--ink-0)",
    }}>
      <SpinnerIcon size={size} />
    </div>
  );
}
