"use client";
/**
 * Read and write one user preference, kept in this browser's localStorage
 * (`trade.pref.<key>`). Every component reading a key shares its value, so
 * the embedded trading panel and the floating card stay in step.
 */
import { useCallback, useRef } from "react";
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
  // The first default, kept: callers pass a literal (a new object every
  // render), and returning that would make every effect that depends on the
  // value run again on every render, forever.
  const fallback = useRef(defaultValue).current;
  const value = stored === undefined ? fallback : stored;

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      store.update((prev) => {
        const p = prev === undefined ? fallback : (prev as T);
        return typeof next === "function" ? (next as (p: T) => T)(p) : next;
      });
    },
    [store, fallback],
  );

  return [value, setValue] as const;
}
