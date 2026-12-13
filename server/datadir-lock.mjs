/**
 * One Trade UI per data folder. Two servers on one TRADE_UI_DATA_DIR would
 * each run the same orders (each with its own memory of what it claimed), so
 * the second refuses to start.
 *
 * `trade-ui.pid` in the folder, created exclusively, holds the owner's pid,
 * host and a heartbeat (its mtime, touched every 15 s). It is taken over
 * when the owner is gone: a pid no longer alive on this host, this very pid
 * (a container restarted: pid 1 again), or a heartbeat older than a minute (a
 * host that cannot see the owner's pid, like another container on a shared
 * volume). Removed on exit.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DATA_DIR_LOCK = "trade-ui.pid";
const HEARTBEAT_MS = 15_000;
const STALE_MS = 60_000;

export class DataDirInUse extends Error {
  constructor(message) {
    super(message);
    this.code = "data_dir_in_use";
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

/**
 * Take the folder, or throw DataDirInUse. → a function that lets it go.
 * @param {string} dir
 * @param {{ now?: () => number }} [opts]
 */
export function lockDataDir(dir, { now = Date.now } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, DATA_DIR_LOCK);
  const me = { pid: process.pid, host: os.hostname(), since: new Date(now()).toISOString() };
  for (let tries = 0; ; tries++) {
    try {
      fs.writeFileSync(file, JSON.stringify(me), { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if (!e || e.code !== "EEXIST" || tries > 2) throw e;
    }
    let owner = null;
    let mtime = 0;
    try {
      owner = JSON.parse(fs.readFileSync(file, "utf8"));
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      /* unreadable: judged by its age alone */
    }
    const sameHost = owner && owner.host === me.host;
    const gone = !owner
      ? now() - mtime > STALE_MS
      : (sameHost && (owner.pid === process.pid || !alive(owner.pid))) || now() - mtime > STALE_MS;
    if (!gone) {
      const who = owner ? `pid ${owner.pid} on ${owner.host}` : "another process";
      throw new DataDirInUse(
        `Another Trade UI (${who}) is using the data folder ${dir}. Stop it first, or give this one its own TRADE_UI_DATA_DIR.`,
      );
    }
    fs.rmSync(file, { force: true });
  }
  const beat = setInterval(() => {
    const t = new Date();
    try { fs.utimesSync(file, t, t); } catch { /* removed meanwhile */ }
  }, HEARTBEAT_MS);
  beat.unref?.();
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    clearInterval(beat);
    try {
      const owner = JSON.parse(fs.readFileSync(file, "utf8"));
      if (owner.pid === me.pid && owner.since === me.since) fs.rmSync(file, { force: true });
    } catch { /* gone already */ }
  };
  process.once("exit", release);
  return release;
}
