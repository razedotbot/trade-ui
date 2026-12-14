"use client";
/**
 * The demo's frame: a strip that says what this is, and the invitation shown
 * whenever something that would trade, sign, hold a wallet, place an order or
 * launch is tried (the server refuses those with `demo`; the UI asks first
 * where it can).
 */
import React, { useEffect, useState } from "react";
import { DEMO_EVENT, DOWNLOAD_URL, KEY_URL, demoBlocked } from "../../lib/demo";
import { withBasePath } from "../../lib/basePath";
import { Icon, Modal, ModalHeader } from "../atoms";

function isOurApi(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    return u.origin === window.location.origin && u.pathname.includes("/api/");
  } catch {
    return false;
  }
}

/** How often the page renews its demo session (the server's lasts 15 minutes). */
const RENEW_MS = 4 * 60_000;

/** How soon after a reload for an ended session another may come. */
const RELOAD_GAP_MS = 60_000;

/**
 * A new session, which only the page can start: load it again (at most once
 * a minute, so a browser that keeps no cookie does not reload forever).
 */
function reloadForSession(): void {
  try {
    const last = Number(sessionStorage.getItem("raze.demoReload") || 0);
    if (Date.now() - last < RELOAD_GAP_MS) return;
    sessionStorage.setItem("raze.demoReload", String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}

/**
 * Any `demo` refusal from the server, whoever made the call, opens the
 * invitation. The session renews every few minutes while the page is open;
 * a call refused because it ended anyway (`demo_session`: the tab slept, the
 * computer was off) loads the page again, which starts a new one.
 */
function useDemoRefusals() {
  useEffect(() => {
    type Wrapped = typeof fetch & { __tradeUiDemo?: true };
    const current = window.fetch as Wrapped & { __original?: typeof fetch };
    const original = current.__original ?? current;
    // Renews the session the page started; one that ended takes the page again.
    const renew = () => original(withBasePath("/api/auth/status"), { cache: "no-store" })
      .then((r) => r.json())
      .then((s: { session?: boolean }) => { if (s?.session === false) reloadForSession(); })
      .catch(() => null);
    const wrapped: Wrapped & { __original?: typeof fetch } = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await original(input, init);
        if (res.status !== 403 || !isOurApi(input)) return res;
        const code = await res.clone().json()
          .then((j: { error?: { code?: string } }) => j?.error?.code ?? null)
          .catch(() => null);
        if (code === "demo_session") reloadForSession();
        if (code === "demo" && (init?.method ?? "GET").toUpperCase() !== "GET") demoBlocked();
        return res;
      },
      { __tradeUiDemo: true as const, __original: original },
    );
    if (!current.__tradeUiDemo) window.fetch = wrapped;
    const timer = window.setInterval(() => void renew(), RENEW_MS);
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last > RENEW_MS) void renew();
      last = Date.now();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}

export function DemoFrame({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState<string | null | false>(false);
  useDemoRefusals();
  useEffect(() => {
    const on = (e: Event) => setOpen(((e as CustomEvent).detail as string | null) ?? null);
    window.addEventListener(DEMO_EVENT, on);
    return () => window.removeEventListener(DEMO_EVENT, on);
  }, []);
  return (
    <>
      <div className="demo-strip" role="note">
        <span className="demo-dot" aria-hidden />
        <span className="demo-text"><b>Live demo</b><span className="demo-long"> · real market data, trading off</span></span>
        <a className="demo-btn demo-primary" href={DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">Get Trade UI</a>
        <a className="demo-btn" href={KEY_URL} target="_blank" rel="noopener noreferrer">Get an API key</a>
      </div>
      {children}
      {open !== false && <DemoInvite what={open} onClose={() => setOpen(false)} />}
      <style>{`
        .demo-strip { position: fixed; z-index: 60; left: 50%; bottom: 40px; transform: translateX(-50%);
          display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 12px; border-radius: 999px;
          background: color-mix(in srgb, var(--ink-1) 92%, transparent); border: 1px solid var(--line);
          box-shadow: 0 8px 28px rgba(0,0,0,.45); font-size: 12px; color: var(--paper-2); white-space: nowrap;
          backdrop-filter: blur(8px); }
        .demo-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--up, #2fd47a);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--up, #2fd47a) 25%, transparent); }
        .demo-text b { color: var(--paper); font-weight: 600; }
        .demo-btn { padding: 5px 11px; border-radius: 999px; border: 1px solid var(--line); color: var(--paper);
          text-decoration: none; font-weight: 600; }
        .demo-btn:hover { background: var(--ink-2); }
        .demo-primary { background: var(--up, #2fd47a); border-color: transparent; color: #08130c; }
        .demo-primary:hover { background: var(--up, #2fd47a); filter: brightness(1.08); }
        @media (max-width: 640px) {
          .demo-strip { bottom: calc(104px + env(safe-area-inset-bottom)); gap: 6px; font-size: 11px; padding: 5px 5px 5px 10px; }
          .demo-long { display: none; }
          .demo-btn { padding: 4px 9px; }
        }
      `}</style>
    </>
  );
}

function DemoInvite({ what, onClose }: { what: string | null; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} width={420}>
      <ModalHeader eyebrow="Demo" title="Trading is off in the demo" icon={Icon.lock(14)} onClose={onClose} />
      <div style={{ padding: "4px 20px 20px", display: "flex", flexDirection: "column", gap: 12, fontSize: 13, color: "var(--paper-2)", lineHeight: 1.5 }}>
        <p style={{ margin: 0 }}>
          {what ? `${what}, you need your own Trade UI.` : "Trades, wallets, orders and launches need your own Trade UI."} It runs on your
          computer or server, and your wallets stay there, encrypted behind your password.
        </p>
        <ol style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
          <li>Get a Raze API key.</li>
          <li>Download the app (Windows, macOS, Linux) or install it on a server with one command.</li>
          <li>Paste the key, choose a password, add a wallet.</li>
        </ol>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <a className="demo-btn demo-primary" style={{ flex: 1, textAlign: "center", padding: "9px 12px" }} href={DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
            Get Trade UI
          </a>
          <a className="demo-btn" style={{ flex: 1, textAlign: "center", padding: "9px 12px" }} href={KEY_URL} target="_blank" rel="noopener noreferrer">
            Get an API key
          </a>
        </div>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--paper-3)" }}>
          Open source, MIT: github.com/razedotbot/trade-ui
        </span>
      </div>
    </Modal>
  );
}
