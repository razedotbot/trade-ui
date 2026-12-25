"use client";
import { useEffect, useState } from "react";
import { friendlyFetchError } from "../api/chainError";

/**
 * One read for `key` (an address): `data` and `error` are always this key's,
 * so an answer that lands after the key changed is never shown under the new
 * one. `read` must be the same function at every render.
 */
export function useRead<T>(key: string | null, read: (key: string) => Promise<T>): { data: T | null; error: string | null; loading: boolean } {
  const [last, setLast] = useState<{ key: string; data: T | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    read(key).then(
      (data) => { if (!cancelled) setLast({ key, data, error: null }); },
      (e) => { if (!cancelled) setLast({ key, data: null, error: friendlyFetchError(e) }); },
    );
    return () => { cancelled = true; };
  }, [key, read]);

  const mine = key && last?.key === key ? last : null;
  return { data: mine?.data ?? null, error: mine?.error ?? null, loading: Boolean(key) && !mine };
}
