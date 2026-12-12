"use client";
/**
 * A value kept in this browser's localStorage under one key: parsed once,
 * shared by every component that reads it, and written through. A write
 * reaches the other components of this tab at once and other tabs through
 * the `storage` event.
 */
import { useSyncExternalStore } from "react";

export interface LocalStore<T> {
  get(): T;
  set(next: T): void;
  update(fn: (prev: T) => T): void;
  subscribe(listener: () => void): () => void;
}

/**
 * @param parse turns the stored JSON into a value; a throw or nothing stored
 *   gives `fallback`.
 */
export function localStore<T>(key: string, parse: (raw: unknown) => T, fallback: T): LocalStore<T> {
  let cached: { value: T } | null = null;
  let watching = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  const read = (): T => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw == null ? fallback : parse(JSON.parse(raw));
    } catch {
      return fallback;
    }
  };

  // Another tab wrote (or cleared) the key: read it again.
  const watch = () => {
    if (watching || typeof window === "undefined") return;
    watching = true;
    window.addEventListener("storage", (e) => {
      if (e.key !== key && e.key !== null) return;
      cached = null;
      emit();
    });
  };

  const store: LocalStore<T> = {
    get() {
      if (typeof window === "undefined") return fallback;
      watch();
      if (!cached) cached = { value: read() };
      return cached.value;
    },
    set(next) {
      cached = { value: next };
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* quota or private mode: this tab still sees the value */
      }
      emit();
    },
    update(fn) {
      store.set(fn(store.get()));
    },
    subscribe(listener) {
      watch();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

/** The store's value, `serverValue` on the server and while hydrating. */
export function useLocalStore<T>(store: LocalStore<T>, serverValue: T): T {
  return useSyncExternalStore(store.subscribe, store.get, () => serverValue);
}

/**
 * A stored object map: each entry is kept when `entry` makes something of it,
 * the rest (and anything that is not an object) is dropped.
 */
export function parseMap<E>(entry: (v: Record<string, unknown>) => E | null) {
  return (raw: unknown): Record<string, E> => {
    const out: Record<string, E> = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!k || !v || typeof v !== "object") continue;
      const e = entry(v as Record<string, unknown>);
      if (e) out[k] = e;
    }
    return out;
  };
}

/** The value when it is a string, else undefined. */
export const optString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
