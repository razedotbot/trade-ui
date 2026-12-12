"use client";
/**
 * Read and write one user preference, kept in this browser's localStorage
 * (`trade.pref.<key>`). Every component reading a key shares its value, so
 * the embedded trading panel and the floating card stay in step.
 */
import { useCallback } from "react";
import { localStore, useLocalStore, type LocalStore } from "../lib/localStore";

const stores = new Map<string, LocalStore<unknown>>();

function prefStore(key: string): LocalStore<unknown> {
  let s = stores.get(key);
  if (!s) {
    s = localStore<unknown>(`trade.pref.${key}`, (raw) => raw, undefined);
    stores.set(key, s);
  }
  return s;
}

export function useUserPreference<T>(
  key: string,
  defaultValue: T,
): readonly [T, (next: T | ((prev: T) => T)) => void] {
  const store = prefStore(key);
  const stored = useLocalStore(store, undefined) as T | undefined;
  const value = stored === undefined ? defaultValue : stored;

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      store.update((prev) => {
        const p = prev === undefined ? defaultValue : (prev as T);
        return typeof next === "function" ? (next as (p: T) => T)(p) : next;
      });
    },
    // `defaultValue` is read only when nothing is stored yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store],
  );

  return [value, setValue] as const;
}
