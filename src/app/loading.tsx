import { SpinnerIcon } from "../components/atoms";

export default function Loading() {
  return (
    <div style={{
      flex: 1,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      minHeight: 0,
      background: "var(--ink-0)",
    }}>
      <div style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 12,
        color: "var(--paper-3)",
      }}>
        <SpinnerIcon size={24} color="var(--amber)" />
      </div>
    </div>
  );
}
