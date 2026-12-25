"use client";
import { useUserWallets } from "./useUserWallets";
import { addressKey } from "../lib/address";
import { shortAddr } from "../lib/format";

/** The user's label of an address when it is one of their own wallets (the
 *  vault's), else null. */
export function useWalletLabel(address: string | null): string | null {
  const { wallets } = useUserWallets();
  if (!address) return null;
  const key = addressKey(address);
  return wallets.find((w) => addressKey(w.pubkey) === key)?.displayLabel ?? null;
}

/** An address as its label (with a small accent dot) when it is one of the
 *  user's own wallets, else shortened to `chars` on each side. */
export function WalletLabel({ address, chars }: { address: string; chars: number }) {
  const label = useWalletLabel(address);
  if (!label) return <span>{shortAddr(address, chars)}</span>;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }} title={address}>
      <span
        aria-hidden
        style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--accent)", flexShrink: 0 }}
      />
      <span style={{ fontWeight: 600, color: "var(--paper)" }}>{label}</span>
    </span>
  );
}
