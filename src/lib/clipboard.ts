"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Copies `text` (resolves whether it worked); `copied` stays true for `ms`
 *  after a copy that worked. */
export function useCopy(ms = 1200): readonly [boolean, (text: string) => Promise<boolean>] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return false; // the clipboard is best-effort
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), ms);
    return true;
  }, [ms]);
  return [copied, copy] as const;
}

/** Saves `text` as a file named `name` through the browser's download. */
export function downloadText(name: string, text: string, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1_000);
}
