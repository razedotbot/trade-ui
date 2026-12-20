"use client";
/**
 * The app's side of updates. On the desktop the Electron main process owns
 * them (electron/update.cjs, reached through `window.tradeUi.update`); on a
 * server the server checks GitHub (server/update.mjs, `GET /api/update`) and
 * the person runs the update. Either way this store holds one state the
 * screens read (components/update): the top bar's button, the update window,
 * What's new and Settings → Updates.
 *
 * `GET /api/update` also carries this version's CHANGELOG.md, which What's
 * new shows once after an update (and on demand).
 */
import { useSyncExternalStore } from "react";
import { request } from "./vault/client";
import { isDemo } from "./demo";
import { compareVersions } from "./changelog";

export type UpdateStatus =
  | "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "installing" | "error" | "off";

export interface UpdateRelease {
  version: string;
  tag: string;
  name: string;
  /** The GitHub release's notes (Markdown). */
  notes: string;
  url: string;
  publishedAt: string;
  /** CHANGELOG.md at the release's tag, when it has one. */
  changelog: string | null;
}

export interface UpdateInstall {
  /** desktop: "auto" (in place) or "download" (by hand); server: how it was installed */
  kind: "auto" | "download" | "script" | "docker" | "source" | "bundle";
  /** desktop: nsis, appimage, deb, mac, portable, tar, dev */
  how?: string;
  /** desktop: why this copy does not update in place */
  reason?: string | null;
  needsPassword?: boolean;
  /** server: the command that updates it */
  command?: string | null;
  url: string | null;
}

export interface UpdateState {
  mode: "desktop" | "server";
  current: string;
  status: UpdateStatus;
  latest: UpdateRelease | null;
  progress?: { received: number; total: number } | null;
  error: string | null;
  checkedAt: number | null;
  /** desktop: download new versions by themselves */
  auto?: boolean;
  skipped?: string | null;
  install: UpdateInstall;
}

interface ServerAnswer extends UpdateState {
  changelog: string | null;
}

interface DesktopBridge {
  get(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  download(): Promise<UpdateState>;
  install(): Promise<UpdateState>;
  skip(version: string | null): Promise<UpdateState>;
  setAuto(on: boolean): Promise<UpdateState>;
  open(): Promise<void>;
  subscribe(cb: (s: UpdateState) => void): () => void;
  onShow(cb: (what: "update" | "whats-new") => void): () => void;
}

export type UpdateScreen = "update" | "whats-new" | null;

interface Store {
  state: UpdateState | null;
  /** This version's CHANGELOG.md. */
  changelog: string | null;
  screen: UpdateScreen;
}

const SKIP_KEY = "trade-ui.update.skipped";
export const WHATS_NEW_SEEN_KEY = "trade-ui.whatsnew.seen";
const POLL_MS = 10 * 60_000;
const SOON_MS = 20_000;

let store: Store = { state: null, changelog: null, screen: null };
const listeners = new Set<() => void>();
let started = false;

function bridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { tradeUi?: { update?: DesktopBridge } }).tradeUi?.update;
  return b && typeof b.get === "function" ? b : null;
}

function setStore(next: Partial<Store>) {
  store = { ...store, ...next };
  for (const l of listeners) l();
}

function localSkipped(): string | null {
  try { return localStorage.getItem(SKIP_KEY); } catch { return null; }
}

function withLocalSkip(s: UpdateState): UpdateState {
  return s.mode === "server" ? { ...s, skipped: localSkipped() } : s;
}

function fromServer(a: ServerAnswer) {
  const { changelog, ...state } = a;
  if (changelog && !store.changelog) setStore({ changelog });
  // On the desktop the main process owns the state; the server only has the changelog.
  if (!bridge()) setStore({ state: withLocalSkip(state) });
}

/** Once, inside the unlocked app. */
export function startUpdates() {
  if (started || typeof window === "undefined" || isDemo()) return;
  started = true;
  const b = bridge();
  if (b) {
    b.subscribe((s) => setStore({ state: s }));
    b.onShow((what) => setStore({ screen: what }));
    void b.get().then((s) => setStore({ state: s })).catch(() => {});
  }
  let first = true;
  const poll = async () => {
    let next = POLL_MS;
    try {
      const a = await request<ServerAnswer>("GET", "/api/update");
      fromServer(a);
      if (first) maybeShowWhatsNew(a.current);
      first = false;
      // The server's first check runs a little after it starts.
      if (a.status === "idle" || a.status === "checking") next = SOON_MS;
    } catch { /* locked or offline: try later */ }
    // On the desktop the main process pushes its state: only the changelog came from here.
    if (!b) window.setTimeout(() => { void poll(); }, next);
  };
  void poll();
}

/** After an update, once: What's new for this version (a fresh install marks it seen at setup). */
function maybeShowWhatsNew(version: string) {
  if (!version || !store.changelog) return;
  let seen: string | null = null;
  try { seen = localStorage.getItem(WHATS_NEW_SEEN_KEY); } catch { return; }
  if (seen && compareVersions(seen, version) >= 0) return;
  if (!new RegExp(`^## v?${version.replace(/\./g, "\\.")}\\s`, "m").test(store.changelog)) {
    markWhatsNewSeen(version);
    return;
  }
  if (!store.screen) setStore({ screen: "whats-new" });
}

export function markWhatsNewSeen(version?: string) {
  const v = version ?? store.state?.current;
  if (!v) return;
  try { localStorage.setItem(WHATS_NEW_SEEN_KEY, v); } catch { /* ignore */ }
}

export function useUpdates(): Store {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => store,
    () => store,
  );
}

export function openUpdateScreen(screen: UpdateScreen) {
  setStore({ screen });
}

export async function checkForUpdates() {
  const b = bridge();
  if (b) {
    setStore({ state: await b.check() });
    return;
  }
  if (store.state) setStore({ state: { ...store.state, status: "checking" } });
  try {
    fromServer(await request<ServerAnswer>("POST", "/api/update/check"));
  } catch (e) {
    if (store.state) setStore({ state: { ...store.state, status: "error", error: e instanceof Error ? e.message : String(e) } });
  }
}

export async function downloadUpdate() {
  const b = bridge();
  if (b) setStore({ state: await b.download() });
}

export async function installUpdate() {
  const b = bridge();
  if (b) setStore({ state: await b.install() });
}

/** Open the installer's download (desktop) or the release page. */
export function openDownload() {
  const b = bridge();
  if (b) {
    void b.open();
    return;
  }
  const url = store.state?.install.url || store.state?.latest?.url;
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}

export async function skipVersion(version: string | null) {
  const b = bridge();
  if (b) {
    setStore({ state: await b.skip(version) });
    return;
  }
  try {
    if (version) localStorage.setItem(SKIP_KEY, version);
    else localStorage.removeItem(SKIP_KEY);
  } catch { /* ignore */ }
  if (store.state) setStore({ state: withLocalSkip(store.state) });
}

export async function setAutoDownload(on: boolean) {
  const b = bridge();
  if (b) setStore({ state: await b.setAuto(on) });
}

/** Whether the top bar shows the update button. */
export function updateNeedsAttention(s: UpdateState | null): boolean {
  if (!s?.latest) return false;
  if (s.status === "ready" || s.status === "installing" || s.status === "downloading") return true;
  return s.skipped !== s.latest.version;
}
