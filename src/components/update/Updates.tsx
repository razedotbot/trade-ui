"use client";
/**
 * Updates on screen (lib/update.ts holds the state):
 *
 *   UpdateButton   the top bar's button, shown while a newer version is out:
 *                  "Update 0.6.1", a progress ring while it downloads,
 *                  "Restart to update" once it is ready
 *   UpdateModal    the new version(s)' changelog, the download, the restart
 *                  (desktop) or the command that updates this server
 *   WhatsNewModal  after an update, once: this version's changes as slides,
 *                  the earlier versions under them
 *   UpdatesPanel   Settings → Updates
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Btn, Icon, Modal, Switch, Tooltip } from "../atoms";
import { SpinnerIcon } from "../atoms/Spinner";
import { useApp } from "../../contexts/AppContext";
import { useIsMobile } from "../../hooks/useMediaQuery";
import {
  checkForUpdates, downloadUpdate, installUpdate, markWhatsNewSeen, openDownload, openUpdateScreen,
  setAutoDownload, skipVersion, startUpdates, updateNeedsAttention, useUpdates,
  type UpdateState,
} from "../../lib/update";
import {
  parseChangelog, prettyDate, releasesBetween, type ChangelogRelease, type ChangelogSlide,
} from "../../lib/changelog";
import { useCopy } from "../../lib/clipboard";

/* ───────── helpers ───────── */

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

function ago(ts: number | null): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

function pct(s: UpdateState): number | null {
  const p = s.progress;
  if (!p || !p.total) return null;
  return Math.min(100, Math.round((p.received / p.total) * 100));
}

/** `code`, **bold** and [links](https://…) inside a line. */
function Inline({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("`")) {
      parts.push(<code key={i++} style={codeStyle}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**")) {
      parts.push(<strong key={i++} style={{ color: "var(--paper)", fontWeight: 600 }}>{tok.slice(2, -2)}</strong>);
    } else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      parts.push(<a key={i++} href={lm?.[2]} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>{lm?.[1]}</a>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

const codeStyle: React.CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: "0.92em",
  background: "var(--ink-2)",
  border: "1px solid var(--line-soft)",
  borderRadius: 4,
  padding: "0 4px",
};

/** GitHub release notes, when a release has no changelog: headings, bullets, paragraphs. */
function NotesView({ md }: { md: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (!list.length) return;
    blocks.push(
      <ul key={blocks.length} style={{ margin: "4px 0 10px", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
        {list.map((l, i) => <li key={i}><Inline text={l} /></li>)}
      </ul>,
    );
    list = [];
  };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) { list.push(bullet[1]); continue; }
    flush();
    if (!line) continue;
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(<div key={blocks.length} style={{ fontSize: h[1].length <= 2 ? 13 : 12, fontWeight: 600, color: "var(--paper)", margin: "10px 0 4px" }}><Inline text={h[2]} /></div>);
    } else {
      blocks.push(<p key={blocks.length} style={{ margin: "0 0 8px" }}><Inline text={line} /></p>);
    }
  }
  flush();
  return <div style={{ fontSize: 12, lineHeight: 1.6, color: "var(--paper-2)" }}>{blocks}</div>;
}

function Chip({ children, strong }: { children: React.ReactNode; strong?: boolean }) {
  return (
    <span style={{
      display: "inline-flex", alignItems: "center",
      height: 22, padding: "0 9px",
      borderRadius: 999,
      fontSize: 11, fontWeight: 500,
      color: strong ? "var(--ink-0)" : "var(--paper-2)",
      background: strong ? "var(--accent)" : "oklch(0.96 0.012 85 / 0.06)",
      border: `1px solid ${strong ? "var(--accent)" : "oklch(0.96 0.012 85 / 0.12)"}`,
      whiteSpace: "nowrap",
    }}>{children}</span>
  );
}

/** The slide's picture: the headline in large type over the accent's glow. */
function Art({ headline, chips, kicker, index, height, mark }: {
  headline: string; chips: string[]; kicker?: string; index?: string; height: number;
  /** large faint type behind the headline (the version) */
  mark?: string;
}) {
  return (
    <div style={{
      position: "relative", overflow: "hidden",
      height,
      background: [
        "radial-gradient(120% 90% at 12% 0%, rgb(61 217 111 / 0.30), transparent 55%)",
        "radial-gradient(90% 80% at 100% 100%, rgb(61 217 111 / 0.14), transparent 60%)",
        "linear-gradient(160deg, var(--ink-2), var(--ink-0))",
      ].join(", "),
      borderBottom: "1px solid var(--line-soft)",
    }}>
      <div aria-hidden style={{
        position: "absolute", inset: 0, opacity: 0.35,
        backgroundImage: "linear-gradient(oklch(0.96 0.012 85 / 0.05) 1px, transparent 1px), linear-gradient(90deg, oklch(0.96 0.012 85 / 0.05) 1px, transparent 1px)",
        backgroundSize: "28px 28px",
        maskImage: "linear-gradient(180deg, #000 20%, transparent 95%)",
        WebkitMaskImage: "linear-gradient(180deg, #000 20%, transparent 95%)",
      }} />
      {mark && (
        <div aria-hidden style={{
          position: "absolute", right: -6, bottom: -28,
          fontSize: height * 0.72, lineHeight: 1, fontWeight: 700, letterSpacing: "-0.06em",
          color: "transparent", WebkitTextStroke: "1px rgb(61 217 111 / 0.22)",
          userSelect: "none", pointerEvents: "none", whiteSpace: "nowrap",
        }}>{mark}</div>
      )}
      <div style={{
        position: "absolute", inset: 0, padding: "18px 24px 20px",
        display: "flex", flexDirection: "column", justifyContent: "space-between",
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingRight: 40, fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", color: "var(--paper-3)", fontWeight: 600 }}>
          <span style={{ color: "var(--accent)" }}>{kicker}</span>
          <span>{index}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{
            fontSize: height >= 180 ? 34 : 28, lineHeight: 1.05, fontWeight: 650,
            letterSpacing: "-0.035em", color: "var(--paper)",
            textWrap: "balance" as React.CSSProperties["textWrap"],
          }}>{headline}</div>
          {chips.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {chips.map((c) => <Chip key={c}>{c}</Chip>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────── host: starts the store, mounts the windows ───────── */

export function UpdateHost() {
  const { state, screen } = useUpdates();
  const { pushToast } = useApp();
  const told = useRef<string | null>(null);
  useEffect(() => { startUpdates(); }, []);

  // Once per version and session: a toast when an update is ready (desktop)
  // or out (server).
  useEffect(() => {
    if (!state?.latest || !updateNeedsAttention(state)) return;
    const ready = state.mode === "desktop" ? state.status === "ready" : state.status === "available";
    const key = `${state.latest.version}:${ready}`;
    if (!ready || told.current === key) return;
    told.current = key;
    pushToast({
      title: state.mode === "desktop" ? "UPDATE READY" : "UPDATE AVAILABLE",
      body: state.mode === "desktop"
        ? `Trade UI ${state.latest.version} is downloaded. Restart from the button at the top, or it installs when you quit.`
        : `Trade UI ${state.latest.version} is out. The button at the top shows what changed and how to update.`,
      tone: "default",
    });
  }, [state, pushToast]);

  return (
    <>
      <UpdateModal open={screen === "update"} onClose={() => openUpdateScreen(null)} />
      <WhatsNewModal open={screen === "whats-new"} onClose={() => { markWhatsNewSeen(); openUpdateScreen(null); }} />
    </>
  );
}

/* ───────── top bar button ───────── */

export function UpdateButton({ compact = false }: { compact?: boolean }) {
  const { state } = useUpdates();
  if (!state?.latest || !updateNeedsAttention(state)) return null;
  const v = state.latest.version;
  const p = pct(state);
  const ready = state.status === "ready";
  const busy = state.status === "downloading" || state.status === "installing";
  const label = ready ? "Restart to update"
    : state.status === "installing" ? "Installing…"
    : state.status === "downloading" ? `Updating${p != null ? ` ${p}%` : "…"}`
    : `Update ${v}`;
  const tip = ready ? `Trade UI ${v} is ready: restart to use it`
    : busy ? `Downloading Trade UI ${v}`
    : `Trade UI ${v} is out: see what changed`;
  return (
    <Tooltip content={tip} placement="bottom">
      <button
        type="button"
        aria-label={label}
        onClick={() => openUpdateScreen("update")}
        className={ready ? "update-pill update-pill-ready" : "update-pill"}
        style={{
          display: "inline-flex", alignItems: "center", gap: 7,
          height: 28, padding: compact ? "0 8px" : "0 11px 0 9px",
          borderRadius: 999,
          border: `1px solid ${ready ? "var(--accent)" : "rgb(61 217 111 / 0.45)"}`,
          background: ready ? "var(--accent)" : "var(--accent-w)",
          color: ready ? "var(--ink-0)" : "var(--accent)",
          fontSize: 12, fontWeight: 600, letterSpacing: "-0.005em",
          cursor: "pointer", whiteSpace: "nowrap",
          transition: "filter 120ms, transform 80ms",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.filter = "brightness(1.12)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.filter = "none"; }}
      >
        {busy ? <ProgressRing value={p} /> : ready ? Icon.refresh(13) : <UpDot />}
        {!compact && <span>{label}</span>}
      </button>
    </Tooltip>
  );
}

function UpDot() {
  return (
    <span style={{ position: "relative", display: "inline-flex", width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
      <span className="update-pulse" aria-hidden />
      {Icon.arrowUp(12)}
    </span>
  );
}

function ProgressRing({ value, size = 14 }: { value: number | null; size?: number }) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  if (value == null) return <SpinnerIcon size={size} color="currentColor" />;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden style={{ transform: "rotate(-90deg)" }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={2} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - value / 100)} style={{ transition: "stroke-dashoffset 200ms" }} />
    </svg>
  );
}

/* ───────── the update window ───────── */

const INSTALL_TEXT: Record<string, string> = {
  script: "This server was installed with install.sh. Run it again on the server: it keeps your settings and wallets, and goes back to this version if the new one does not start.",
  docker: "This server runs in Docker. In the folder of your docker-compose.yml, pull the new code and rebuild:",
  source: "This server runs from a checkout. In its folder, pull and build, then restart it (npm start, or your service):",
  bundle: "Download the new server bundle (raze-trade-ui-server.tar.gz) from the release, put it in place of this one and restart.",
};

export function UpdateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state } = useUpdates();
  const isMobile = useIsMobile();
  if (!open || !state) return <Modal open={false}>{null}</Modal>;
  const latest = state.latest;
  return (
    <Modal open={open} onClose={onClose} width={600} mobileVariant={isMobile ? "sheet" : "center"}>
      {latest ? <UpdateAvailable state={state} onClose={onClose} /> : <UpToDate state={state} onClose={onClose} />}
    </Modal>
  );
}

function CloseX({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={onClose}
      style={{
        position: "absolute", top: 12, right: 12, zIndex: 2,
        width: 28, height: 28, display: "inline-flex", alignItems: "center", justifyContent: "center",
        borderRadius: 7, border: "1px solid var(--line-soft)", background: "oklch(0.14 0.006 65 / 0.6)",
        color: "var(--paper-2)", cursor: "pointer",
      }}
    >
      {Icon.close(11)}
    </button>
  );
}

function UpToDate({ state, onClose }: { state: UpdateState; onClose: () => void }) {
  const checking = state.status === "checking";
  const off = state.status === "off";
  const failed = state.status === "error";
  return (
    <div style={{ position: "relative", display: "flex", flexDirection: "column" }}>
      <CloseX onClose={onClose} />
      <div style={{ padding: "34px 28px 26px", display: "flex", flexDirection: "column", alignItems: "center", gap: 12, textAlign: "center" }}>
        <div style={{
          width: 56, height: 56, borderRadius: 16,
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          background: failed ? "var(--sell-w)" : "var(--accent-w)",
          color: failed ? "var(--sell)" : "var(--accent)",
          border: `1px solid ${failed ? "var(--sell)" : "rgb(61 217 111 / 0.4)"}`,
        }}>
          {checking ? <SpinnerIcon size={22} color="var(--accent)" /> : failed ? Icon.refresh(22) : Icon.check(24)}
        </div>
        <div style={{ fontSize: 18, fontWeight: 650, letterSpacing: "-0.02em", color: "var(--paper)" }}>
          {checking ? "Checking for updates…" : failed ? "Could not check for updates" : off ? `Trade UI ${state.current}` : "You're up to date"}
        </div>
        <div style={{ fontSize: 12, color: "var(--paper-3)", lineHeight: 1.6, maxWidth: 420 }}>
          {failed ? state.error
            : off ? "Update checks are off on this server (TRADE_UI_UPDATE_CHECK=0)."
            : <>Trade UI {state.current} is the newest version. Checked {ago(state.checkedAt)}.</>}
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "12px 20px", borderTop: "1px solid var(--line-soft)", background: "var(--ink-0)" }}>
        <Btn tone="quiet" size="sm" onClick={() => openUpdateScreen("whats-new")} icon={Icon.starLine(12)}>What&apos;s new in {state.current}</Btn>
        <div style={{ display: "flex", gap: 8 }}>
          {!off && <Btn tone="ghost" size="sm" disabled={checking} onClick={() => void checkForUpdates()} icon={Icon.refresh(12)}>Check again</Btn>}
          <Btn tone="primary" size="sm" onClick={onClose}>Done</Btn>
        </div>
      </div>
    </div>
  );
}

function UpdateAvailable({ state, onClose }: { state: UpdateState; onClose: () => void }) {
  const latest = state.latest!;
  const releases = useMemo(
    () => releasesBetween(parseChangelog(latest.changelog), state.current, latest.version),
    [latest.changelog, latest.version, state.current],
  );
  const desktop = state.mode === "desktop";
  const s = state.status;
  const p = pct(state);
  const eyebrow = s === "ready" ? "Ready to install"
    : s === "downloading" ? "Downloading"
    : s === "installing" ? "Installing"
    : "Update available";
  const behind = releases.length > 1 ? `${releases.length} versions` : null;
  const headTitle = releases[0]?.title || latest.name;

  return (
    <div style={{ position: "relative", display: "flex", flexDirection: "column", maxHeight: "min(760px, 88vh)" }}>
      <CloseX onClose={onClose} />
      <div style={{
        position: "relative", overflow: "hidden", flexShrink: 0,
        padding: "22px 24px 20px",
        background: [
          "radial-gradient(110% 120% at 0% 0%, rgb(61 217 111 / 0.28), transparent 55%)",
          "linear-gradient(160deg, var(--ink-2), var(--ink-1))",
        ].join(", "),
        borderBottom: "1px solid var(--line-soft)",
      }}>
        <div style={{ fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", fontWeight: 600, color: "var(--accent)" }}>{eyebrow}</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginTop: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 34, fontWeight: 650, letterSpacing: "-0.04em", color: "var(--paper)", lineHeight: 1 }}>Trade UI {latest.version}</span>
        </div>
        <div style={{ marginTop: 8, fontSize: 13, color: "var(--paper-2)", lineHeight: 1.45, paddingRight: 30 }}>{headTitle}</div>
        <div style={{ display: "flex", gap: 6, marginTop: 12, flexWrap: "wrap" }}>
          <Chip>You have {state.current}</Chip>
          {latest.publishedAt && <Chip>Released {prettyDate(latest.publishedAt)}</Chip>}
          {behind && <Chip>{behind} behind</Chip>}
        </div>
      </div>

      {desktop && <DesktopStatus state={state} pctValue={p} />}

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "16px 24px 18px", display: "flex", flexDirection: "column", gap: 18 }}>
        {releases.length > 0
          ? releases.map((r, i) => <ReleaseBlock key={r.version} release={r} first={i === 0} />)
          : <NotesView md={latest.notes || "No notes for this release."} />}
        {!desktop && <ServerHowTo state={state} />}
        {desktop && state.install.kind === "download" && (
          <Notice tone="info">
            {state.install.reason ?? "This copy does not update in place."} Download the new installer and open it: your settings and wallets stay.
          </Notice>
        )}
      </div>

      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap",
        padding: "12px 20px", borderTop: "1px solid var(--line-soft)", background: "var(--ink-0)", flexShrink: 0,
      }}>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          {s !== "ready" && s !== "installing" && state.skipped !== latest.version && (
            <Btn tone="quiet" size="sm" onClick={() => { void skipVersion(latest.version); onClose(); }}>Skip this version</Btn>
          )}
          <a href={latest.url} target="_blank" rel="noopener noreferrer"
            style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--paper-3)", textDecoration: "none", padding: "0 8px" }}>
            Release notes {Icon.ext(11)}
          </a>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Btn tone="ghost" size="md" onClick={onClose}>Later</Btn>
          <PrimaryAction state={state} onClose={onClose} />
        </div>
      </div>
    </div>
  );
}

function PrimaryAction({ state, onClose }: { state: UpdateState; onClose: () => void }) {
  const [copied, copy] = useCopy(1600);
  const s = state.status;
  if (state.mode === "server") {
    const cmd = state.install.command;
    if (!cmd) return <Btn tone="primary" size="md" icon={Icon.ext(12)} onClick={() => openDownload()}>Open the release</Btn>;
    return (
      <Btn tone="primary" size="md" icon={copied ? Icon.check(12) : Icon.copy(12)}
        onClick={() => { void copy(cmd); }}>
        {copied ? "Copied" : "Copy the command"}
      </Btn>
    );
  }
  if (state.install.kind === "download") {
    return <Btn tone="primary" size="md" icon={Icon.arrowDown(12)} onClick={() => { openDownload(); onClose(); }}>Download</Btn>;
  }
  if (s === "ready") {
    return <Btn tone="primary" size="md" icon={Icon.refresh(12)} onClick={() => void installUpdate()}>Restart now</Btn>;
  }
  if (s === "installing") return <Btn tone="primary" size="md" disabled icon={<SpinnerIcon size={12} color="var(--ink-0)" />}>Installing…</Btn>;
  if (s === "downloading") return <Btn tone="primary" size="md" disabled icon={<SpinnerIcon size={12} color="var(--ink-0)" />}>Downloading…</Btn>;
  return <Btn tone="primary" size="md" icon={Icon.arrowDown(12)} onClick={() => void downloadUpdate()}>{s === "error" ? "Try again" : "Download and install"}</Btn>;
}

function DesktopStatus({ state, pctValue }: { state: UpdateState; pctValue: number | null }) {
  const s = state.status;
  if (state.install.kind === "download") return null;
  const prog = state.progress;
  const ready = s === "ready" || s === "installing";
  return (
    <div style={{ padding: "12px 24px", borderBottom: "1px solid var(--line-soft)", background: "var(--ink-1)", display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, fontSize: 12 }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: state.error ? "var(--sell)" : ready ? "var(--accent)" : "var(--paper-2)" }}>
          {state.error ? Icon.close(11) : ready ? Icon.check(13) : s === "downloading" ? <SpinnerIcon size={12} color="var(--paper-2)" /> : Icon.arrowDown(12)}
          {state.error ? state.error
            : s === "installing" ? "Installing: Trade UI opens again in a moment"
            : ready ? "Downloaded and verified against the release's SHA-256"
            : s === "downloading" ? "Downloading in the background"
            : state.auto === false ? "Not downloaded yet: automatic downloads are off"
            : "Not downloaded yet"}
        </span>
        {prog && prog.total > 0 && (s === "downloading" || ready) && (
          <span style={{ color: "var(--paper-3)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
            {s === "downloading" ? `${mb(prog.received)} of ${mb(prog.total)}` : mb(prog.total)}
          </span>
        )}
      </div>
      {(s === "downloading" || ready) && (
        <div style={{ height: 4, borderRadius: 4, background: "var(--ink-3)", overflow: "hidden" }}>
          <div style={{
            height: "100%", width: `${ready ? 100 : pctValue ?? 8}%`,
            background: "var(--accent)", borderRadius: 4,
            transition: "width 220ms ease",
          }} />
        </div>
      )}
      {(ready || s === "available" || s === "downloading") && (
        <div style={{ fontSize: 11, color: "var(--paper-4)", lineHeight: 1.5 }}>
          {state.install.needsPassword
            ? "Installing the .deb asks for your computer's password. "
            : "Installs when you restart, or when you quit Trade UI. "}
          Restarting locks Trade UI: orders and alerts pause until you unlock it again.
        </div>
      )}
    </div>
  );
}

function ReleaseBlock({ release, first }: { release: ChangelogRelease; first: boolean }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 650, color: "var(--paper)" }}>{release.version}</span>
        <span style={{ fontSize: 11, color: "var(--paper-4)" }}>{prettyDate(release.date)}</span>
        {!first && release.title && <span style={{ fontSize: 12, color: "var(--paper-2)" }}>· {release.title}</span>}
      </div>
      {release.summary && <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: "var(--paper-2)" }}><Inline text={release.summary} /></p>}
      <div style={{ display: "grid", gap: 8 }}>
        {release.slides.map((sl) => <SlideCard key={sl.title} slide={sl} />)}
      </div>
    </section>
  );
}

function SlideCard({ slide }: { slide: ChangelogSlide }) {
  return (
    <div style={{
      display: "grid", gridTemplateColumns: "3px 1fr", gap: 12,
      padding: "11px 14px 12px 0",
      background: "var(--ink-2)", border: "1px solid var(--line-soft)", borderRadius: 8,
      overflow: "hidden",
    }}>
      <span style={{ background: "var(--accent)", opacity: 0.8 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--paper)" }}>{slide.title}</span>
          {slide.chips.slice(0, 3).map((c) => (
            <span key={c} style={{ fontSize: 10, color: "var(--paper-3)", border: "1px solid var(--line)", borderRadius: 999, padding: "1px 7px" }}>{c}</span>
          ))}
        </div>
        <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--paper-2)" }}><Inline text={slide.text} /></div>
      </div>
    </div>
  );
}

function Notice({ children, tone }: { children: React.ReactNode; tone: "info" | "warn" }) {
  return (
    <div style={{
      fontSize: 12, lineHeight: 1.55, color: "var(--paper-2)",
      padding: "10px 12px", borderRadius: 8,
      background: tone === "warn" ? "oklch(0.80 0.14 85 / 0.08)" : "var(--ink-2)",
      border: `1px solid ${tone === "warn" ? "oklch(0.80 0.14 85 / 0.35)" : "var(--line-soft)"}`,
    }}>{children}</div>
  );
}

function CommandBox({ command }: { command: string }) {
  const [copied, copy] = useCopy(1600);
  return (
    <div style={{ display: "flex", alignItems: "stretch", border: "1px solid var(--line)", borderRadius: 8, overflow: "hidden", background: "var(--ink-0)" }}>
      <code style={{ ...codeStyle, border: 0, background: "transparent", flex: 1, padding: "10px 12px", fontSize: 11.5, color: "var(--paper)", overflowX: "auto", whiteSpace: "nowrap" }}>
        <span style={{ color: "var(--accent)", userSelect: "none", marginRight: 8 }}>$</span>{command}
      </code>
      <button
        type="button"
        onClick={() => { void copy(command); }}
        aria-label="Copy the command"
        style={{ border: 0, borderLeft: "1px solid var(--line)", background: "var(--ink-2)", color: copied ? "var(--accent)" : "var(--paper-2)", padding: "0 12px", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11 }}
      >
        {copied ? Icon.check(12) : Icon.copy(12)} {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function ServerHowTo({ state }: { state: UpdateState }) {
  const kind = state.install.kind;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
      <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", fontWeight: 600, color: "var(--paper-3)" }}>How to update this server</div>
      <div style={{ fontSize: 12, lineHeight: 1.6, color: "var(--paper-2)" }}>{INSTALL_TEXT[kind] ?? INSTALL_TEXT.bundle}</div>
      {state.install.command && <CommandBox command={state.install.command} />}
      <Notice tone="warn">Updating restarts Trade UI: the vault locks, and orders and alerts pause until you unlock it again.</Notice>
    </section>
  );
}

/* ───────── What's new ───────── */

export function WhatsNewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { changelog, state } = useUpdates();
  const isMobile = useIsMobile();
  const releases = useMemo(() => parseChangelog(changelog), [changelog]);
  const current = state?.current;
  const idx = Math.max(0, releases.findIndex((r) => r.version === current));
  const release = releases[idx];
  const earlier = releases.slice(idx + 1);
  const [slide, setSlide] = useState(0);
  const [history, setHistory] = useState(false);
  const slides = release?.slides ?? [];
  const last = slides.length - 1;

  useEffect(() => { if (open) { setSlide(0); setHistory(false); } }, [open]);

  const go = useCallback((d: number) => setSlide((s) => Math.max(0, Math.min(last, s + d))), [last]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, go]);

  if (!open || !release) return <Modal open={false}>{null}</Modal>;
  const sl = slides[slide];
  return (
    <Modal open={open} onClose={onClose} width={600} mobileVariant={isMobile ? "sheet" : "center"}>
      <div style={{ position: "relative", display: "flex", flexDirection: "column", maxHeight: "min(760px, 90vh)" }}>
        <CloseX onClose={onClose} />
        {!history ? (
          <>
            {sl ? (
              <div key={slide} className="whatsnew-slide">
                <Art
                  height={isMobile ? 190 : 220}
                  kicker={`What's new in ${release.version}`}
                  index={slides.length > 1 ? `${String(slide + 1).padStart(2, "0")} / ${String(slides.length).padStart(2, "0")}` : prettyDate(release.date)}
                  headline={sl.headline}
                  chips={sl.chips}
                  mark={release.version.split(".").slice(0, 2).join(".")}
                />
                <div style={{ padding: "18px 24px 8px", display: "flex", flexDirection: "column", gap: 8, minHeight: 130 }}>
                  <div style={{ fontSize: 16, fontWeight: 650, letterSpacing: "-0.015em", color: "var(--paper)" }}>{sl.title}</div>
                  <div style={{ fontSize: 13, lineHeight: 1.65, color: "var(--paper-2)" }}><Inline text={sl.text} /></div>
                </div>
              </div>
            ) : (
              <div style={{ padding: "28px 24px" }}>
                <div style={{ fontSize: 18, fontWeight: 650, color: "var(--paper)" }}>{release.title}</div>
                <p style={{ fontSize: 13, color: "var(--paper-2)", lineHeight: 1.6 }}>{release.summary}</p>
              </div>
            )}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 20px", borderTop: "1px solid var(--line-soft)", background: "var(--ink-0)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {slides.length > 1 && (
                  <div style={{ display: "flex", gap: 5 }} role="tablist" aria-label="Slides">
                    {slides.map((s, i) => (
                      <button key={s.title} type="button" role="tab" aria-selected={i === slide} aria-label={s.title}
                        onClick={() => setSlide(i)}
                        style={{ width: i === slide ? 18 : 6, height: 6, borderRadius: 6, border: 0, padding: 0, cursor: "pointer", background: i === slide ? "var(--accent)" : "var(--ink-3)", transition: "width 180ms, background 180ms" }} />
                    ))}
                  </div>
                )}
                {earlier.length > 0 && (
                  <button type="button" onClick={() => setHistory(true)}
                    style={{ border: 0, background: "transparent", color: "var(--paper-3)", fontSize: 12, cursor: "pointer", padding: "0 6px" }}>
                    Earlier updates
                  </button>
                )}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {slide > 0 && <Btn tone="ghost" size="md" onClick={() => go(-1)}>Back</Btn>}
                {slide < last
                  ? <Btn tone="primary" size="md" onClick={() => go(1)}>Next</Btn>
                  : <Btn tone="primary" size="md" onClick={onClose}>Finish</Btn>}
              </div>
            </div>
          </>
        ) : (
          <>
            <div style={{ padding: "18px 24px 12px", borderBottom: "1px solid var(--line-soft)", background: "var(--ink-1)" }}>
              <div style={{ fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", fontWeight: 600, color: "var(--accent)" }}>Changelog</div>
              <div style={{ fontSize: 18, fontWeight: 650, letterSpacing: "-0.02em", color: "var(--paper)", marginTop: 6 }}>Earlier updates</div>
            </div>
            <div style={{ overflowY: "auto", padding: "14px 24px 18px", display: "flex", flexDirection: "column", gap: 18 }}>
              {earlier.map((r) => <ReleaseBlock key={r.version} release={r} first={false} />)}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 20px", borderTop: "1px solid var(--line-soft)", background: "var(--ink-0)" }}>
              <Btn tone="ghost" size="md" onClick={() => setHistory(false)}>Back to {release.version}</Btn>
              <Btn tone="primary" size="md" onClick={onClose}>Done</Btn>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ───────── Settings → Updates ───────── */

export function UpdatesPanel({ Row }: { Row: React.ComponentType<{ label: string; hint?: string; children: React.ReactNode }> }) {
  const { state } = useUpdates();
  if (!state) {
    return <div style={{ fontSize: 12, color: "var(--paper-3)", padding: "12px 0" }}>Loading…</div>;
  }
  const s = state.status;
  const latest = state.latest;
  const statusText = latest
    ? s === "ready" ? `Trade UI ${latest.version} is downloaded: restart to use it.`
      : s === "downloading" ? `Downloading Trade UI ${latest.version}…`
      : s === "installing" ? "Installing…"
      : `Trade UI ${latest.version} is out.`
    : s === "checking" ? "Checking…"
    : s === "error" ? `Last check failed: ${state.error}`
    : s === "off" ? "Update checks are off on this server (TRADE_UI_UPDATE_CHECK=0)."
    : `Up to date · checked ${ago(state.checkedAt)}`;
  return (
    <div>
      <Row label={`Trade UI ${state.current}`} hint={statusText}>
        {latest
          ? <Btn tone="primary" size="sm" onClick={() => openUpdateScreen("update")} icon={s === "ready" ? Icon.refresh(12) : Icon.arrowUp(12)}>{s === "ready" ? "Restart to update" : "See the update"}</Btn>
          : s !== "off" && <Btn tone="ghost" size="sm" disabled={s === "checking"} onClick={() => { void checkForUpdates().then(() => openUpdateScreen("update")); }} icon={Icon.refresh(12)}>Check for updates</Btn>}
      </Row>
      {state.mode === "desktop" && state.install.kind === "auto" && (
        <Row label="Download updates automatically" hint="New versions download in the background, are checked against the release's SHA-256, and install when you restart or quit.">
          <Switch size={20} on={state.auto !== false} onChange={(on: boolean) => void setAutoDownload(on)} />
        </Row>
      )}
      {state.mode === "desktop" && state.install.kind === "download" && (
        <Row label="Updates" hint={`${state.install.reason ?? ""} Trade UI tells you when a new version is out and opens its download.`.trim()}>
          <span />
        </Row>
      )}
      {state.mode === "server" && state.install.command && (
        <div style={{ padding: "12px 0", borderBottom: "1px solid var(--line-soft)", display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--paper)" }}>How to update this server</span>
          <span style={{ fontSize: 11, color: "var(--paper-4)" }}>{INSTALL_TEXT[state.install.kind] ?? INSTALL_TEXT.bundle}</span>
          <CommandBox command={state.install.command} />
        </div>
      )}
      {latest && state.skipped === latest.version && (
        <Row label={`Skipped ${latest.version}`} hint="The top bar does not show this version.">
          <Btn tone="ghost" size="sm" onClick={() => void skipVersion(null)}>Show it again</Btn>
        </Row>
      )}
      <Row label="What's new" hint={`The changes in ${state.current}, and every earlier version.`}>
        <Btn tone="ghost" size="sm" onClick={() => openUpdateScreen("whats-new")} icon={Icon.starLine(12)}>Open</Btn>
      </Row>
      <Row label="All releases" hint="Every version's notes, installers and checksums on GitHub.">
        <a href="https://github.com/razedotbot/trade-ui/releases" target="_blank" rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--paper-2)", textDecoration: "none", border: "1px solid var(--line)", borderRadius: 4, padding: "4px 10px", height: 26, boxSizing: "border-box" }}>
          GitHub {Icon.ext(11)}
        </a>
      </Row>
    </div>
  );
}
