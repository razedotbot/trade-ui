"use strict";
/**
 * The desktop app updates itself from GitHub releases (server/release.mjs
 * says which is the newest and which file fits this machine).
 *
 * 15 s after start, then every hour, it asks for the newest release. When one
 * is newer, its file for this install is downloaded into
 * `<userData>/updates/<version>/` and checked against the release's
 * SHA256SUMS.txt; then the window offers "Restart to update". The update goes
 * in on that click, or when the app quits: nothing restarts by itself, since a
 * restart locks the vault and stops the orders until it is unlocked again.
 *
 *   Windows (installer)  the release's setup.exe runs silently over this one
 *                        (`/S --updated`, the install mode and folder it had)
 *   Linux AppImage       the new AppImage takes the old file's name in one
 *                        rename (the running copy keeps its mounted image)
 *   Linux .deb           `pkexec dpkg -i` (asks for the password; never on quit)
 *   macOS                the zip is unpacked beside the app and the bundles
 *                        swap names, so the new one sits at the same path; a
 *                        failed swap puts the old one back
 *
 * Not updated in place: the Windows portable exe, the Linux tar.gz, an app run
 * from the dmg or from a folder it cannot write to, and a checkout
 * (`npm run electron`). Those get the same changelog and a "Download" button.
 *
 * TRADE_UI_UPDATE_API / TRADE_UI_UPDATE_RAW read releases from another server
 * (a local mirror, to try this).
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 60 * 60_000;

/** How this copy was installed: what it can update itself from. */
function detectKind(app, env = process.env) {
  if (!app.isPackaged) return "dev";
  if (process.platform === "win32") return env.PORTABLE_EXECUTABLE_FILE ? "portable" : "nsis";
  if (process.platform === "darwin") return "mac";
  if (process.platform === "linux") {
    if (env.APPIMAGE) return "appimage";
    try {
      // electron-builder writes it into a deb's resources.
      if (fs.readFileSync(path.join(process.resourcesPath, "package-type"), "utf8").trim() === "deb") return "deb";
    } catch { /* not a deb */ }
    return "tar";
  }
  return "other";
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The installed Raze Trade UI.app, when this copy can be swapped. */
function macBundle() {
  const bundle = path.resolve(process.execPath, "..", "..", "..");
  if (!bundle.endsWith(".app")) return null;
  // Run from the dmg, or moved by Gatekeeper's App Translocation.
  if (bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/")) return null;
  return writable(path.dirname(bundle)) ? bundle : null;
}

/** Why this copy does not update in place, or null when it does. */
function selfUpdateBlocker(kind, env = process.env) {
  switch (kind) {
    case "nsis": return null;
    case "appimage": return writable(path.dirname(env.APPIMAGE)) ? null : "The folder of the AppImage is read-only.";
    case "deb": return fs.existsSync("/usr/bin/pkexec") ? null : "Installing a .deb needs pkexec.";
    case "mac": return macBundle() ? null : "Move Raze Trade UI to Applications to get updates in place.";
    case "portable": return "The portable version does not update in place.";
    case "tar": return "The tar.gz version does not update in place.";
    case "dev": return "A copy run from the source does not update itself.";
    default: return "This system does not update in place.";
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr || "") }));
      else resolve(String(stdout || ""));
    });
  });
}

/**
 * @param {{
 *   app: import("electron").App,
 *   releases: () => Promise<typeof import("../server/release.mjs")>,
 *   beforeRestart: () => Promise<void>,
 *   resume: () => Promise<void>,
 *   onState: (state: object) => void,
 *   log?: (msg: string) => void,
 * }} deps
 */
function createUpdater({ app, releases, beforeRestart, resume, onState, log = () => {} }) {
  const version = app.getVersion();
  const kind = detectKind(app);
  const platform = process.platform;
  const arch = process.arch;
  const prefsFile = path.join(app.getPath("userData"), "update.json");
  const stageRoot = path.join(app.getPath("userData"), "updates");

  let prefs = { auto: true, skipped: null };
  try {
    prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefsFile, "utf8")) };
  } catch { /* defaults */ }

  /** @type {any} */
  let latest = null; // the newest release, when newer than this version
  let status = "idle";
  let error = null;
  let checkedAt = null;
  let progress = null;
  let staged = null; // { version, file }
  let checking = null;
  let downloading = null;
  let timer = null;

  const blocker = selfUpdateBlocker(kind);

  function savePrefs() {
    try {
      fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
      fs.writeFileSync(prefsFile, `${JSON.stringify(prefs)}\n`);
    } catch (e) {
      log(`update: cannot save preferences: ${e.message}`);
    }
  }

  function manualUrl() {
    if (!latest) return null;
    const name = latest.manualAsset;
    return (name && latest.assets?.[name]?.url) || latest.url;
  }

  function state() {
    return {
      mode: "desktop",
      current: version,
      status,
      latest: latest
        ? { version: latest.version, tag: latest.tag, name: latest.name, notes: latest.notes, url: latest.url, publishedAt: latest.publishedAt, changelog: latest.changelog }
        : null,
      progress,
      error,
      checkedAt,
      auto: prefs.auto !== false,
      skipped: prefs.skipped || null,
      install: {
        kind: blocker || (latest && !latest.asset) ? "download" : "auto",
        how: kind,
        reason: blocker,
        needsPassword: kind === "deb",
        url: manualUrl(),
      },
    };
  }

  function emit() {
    try { onState(state()); } catch { /* window gone */ }
  }

  function set(next) {
    if (next.status !== undefined) status = next.status;
    if ("error" in next) error = next.error;
    if ("progress" in next) progress = next.progress;
    emit();
  }

  async function cleanStage(keep) {
    let entries = [];
    try { entries = await fsp.readdir(stageRoot); } catch { return; }
    for (const e of entries) {
      if (e !== keep) await fsp.rm(path.join(stageRoot, e), { recursive: true, force: true }).catch(() => {});
    }
  }

  async function check({ manual = false } = {}) {
    if (status === "installing" || downloading) return state();
    if (checking) return checking;
    checking = (async () => {
      const before = status;
      if (manual || before === "idle" || before === "latest" || before === "error") set({ status: "checking", error: null });
      try {
        const rel = await releases();
        const found = await rel.latestRelease({
          signal: AbortSignal.timeout(20_000),
          api: process.env.TRADE_UI_UPDATE_API || undefined,
          raw: process.env.TRADE_UI_UPDATE_RAW || undefined,
        });
        checkedAt = Date.now();
        if (!found || !rel.isNewer(found.version, version)) {
          latest = null;
          staged = null;
          void cleanStage(null);
          set({ status: "latest", error: null, progress: null });
          return state();
        }
        const asset = rel.assetFor({ platform, arch, kind });
        latest = {
          ...found,
          asset: asset && found.assets[asset] && found.sums[asset] ? asset : null,
          manualAsset: rel.manualAssetFor({ platform, arch, kind }),
        };
        if (staged && staged.version === latest.version) {
          set({ status: "ready", error: null });
          return state();
        }
        if (await findStaged()) {
          set({ status: "ready", error: null });
          return state();
        }
        set({ status: "available", error: null, progress: null });
        if (latest.asset && !blocker && prefs.auto !== false && prefs.skipped !== latest.version) void download();
      } catch (e) {
        checkedAt = Date.now();
        log(`update: check failed: ${e.message}`);
        // A failed hourly check keeps what an earlier one found.
        if (manual || !latest) set({ status: latest ? (staged ? "ready" : "available") : "error", error: e.message });
      } finally {
        checking = null;
      }
      return state();
    })();
    return checking;
  }

  /** A download of this version kept from before (checked again). */
  async function findStaged() {
    if (!latest?.asset) return false;
    const file = path.join(stageRoot, latest.version, latest.asset);
    try {
      const hash = crypto.createHash("sha256");
      await pipeline(fs.createReadStream(file), hash);
      if (hash.digest("hex") !== latest.sums[latest.asset]) return false;
      staged = { version: latest.version, file };
      return true;
    } catch {
      return false;
    }
  }

  async function download() {
    if (!latest?.asset || blocker) return state();
    if (downloading) return state();
    if (staged?.version === latest.version) return state();
    const rel = latest;
    downloading = (async () => {
      const dir = path.join(stageRoot, rel.version);
      const file = path.join(dir, rel.asset);
      const part = `${file}.part`;
      try {
        await cleanStage(rel.version);
        await fsp.mkdir(dir, { recursive: true });
        const { url, size } = rel.assets[rel.asset];
        set({ status: "downloading", error: null, progress: { received: 0, total: size || 0 } });
        const r = await fetch(url, { headers: { "user-agent": "raze-trade-ui" }, redirect: "follow" });
        if (!r.ok || !r.body) throw new Error(`the download answered ${r.status}`);
        const total = Number(r.headers.get("content-length")) || size || 0;
        const hash = crypto.createHash("sha256");
        let received = 0;
        let shown = 0;
        const meter = new Transform({
          transform(chunk, _enc, cb) {
            hash.update(chunk);
            received += chunk.length;
            const now = Date.now();
            if (now - shown > 200) {
              shown = now;
              set({ progress: { received, total } });
            }
            cb(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(r.body), meter, fs.createWriteStream(part, { mode: 0o700 }));
        const got = hash.digest("hex");
        if (got !== rel.sums[rel.asset]) {
          await fsp.rm(part, { force: true });
          throw new Error("the download does not match the release's checksum: it was thrown away");
        }
        await fsp.rename(part, file);
        if (latest !== rel) return;
        staged = { version: rel.version, file };
        set({ status: "ready", error: null, progress: { received, total: total || received } });
        log(`update: ${rel.version} downloaded and verified`);
      } catch (e) {
        await fsp.rm(part, { force: true }).catch(() => {});
        log(`update: download failed: ${e.message}`);
        if (latest === rel) set({ status: "error", error: `Download failed: ${e.message}`, progress: null });
      } finally {
        downloading = null;
      }
    })();
    return state();
  }

  let stopped = false;
  async function stop() {
    stopped = true;
    await beforeRestart();
  }

  /** Put the staged version in place. `restart`: open it afterwards. */
  async function apply({ restart }) {
    const beforeRestart = stop;
    const file = staged.file;
    if (kind === "nsis") {
      await beforeRestart();
      const args = ["/S", "--updated"];
      if (restart) args.push("--force-run");
      spawn(file, args, { detached: true, stdio: "ignore" }).unref();
      return;
    }
    if (kind === "appimage") {
      const target = process.env.APPIMAGE;
      const tmp = path.join(path.dirname(target), `.${path.basename(target)}.update-${process.pid}`);
      await fsp.copyFile(file, tmp);
      await fsp.chmod(tmp, 0o755);
      await fsp.rename(tmp, target);
      // The same flags (a --no-sandbox the person starts it with) on the new copy.
      if (restart) app.relaunch({ execPath: target, args: process.argv.slice(1) });
      await beforeRestart();
      return;
    }
    if (kind === "deb") {
      // While the old version still runs: a refused password changes nothing.
      try {
        await run("pkexec", ["dpkg", "-i", file]);
      } catch (e) {
        const code = e.code;
        throw new Error(code === 126 || code === 127
          ? "The update was not installed: the password was not given."
          : `The update was not installed: ${(e.stderr || e.message).trim().split("\n").pop()}`);
      }
      if (restart) app.relaunch();
      await beforeRestart();
      return;
    }
    if (kind === "mac") {
      const bundle = macBundle();
      const unpack = path.join(path.dirname(bundle), `.raze-trade-ui-update-${process.pid}`);
      await fsp.rm(unpack, { recursive: true, force: true });
      await run("/usr/bin/ditto", ["-x", "-k", file, unpack]);
      const fresh = (await fsp.readdir(unpack)).find((n) => n.endsWith(".app"));
      if (!fresh) throw new Error("the update has no app inside");
      const old = `${bundle}.old-${process.pid}`;
      await beforeRestart();
      await fsp.rename(bundle, old);
      try {
        await fsp.rename(path.join(unpack, fresh), bundle);
      } catch (e) {
        await fsp.rename(old, bundle);
        throw e;
      }
      await fsp.rm(unpack, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
      if (restart) app.relaunch();
      return;
    }
    throw new Error("this copy does not update in place");
  }

  let applied = false;

  return {
    state,
    check,
    download,
    start() {
      // Leftovers of a swap the app was quit in the middle of.
      const bundle = platform === "darwin" ? macBundle() : null;
      if (bundle) {
        for (const n of fs.readdirSync(path.dirname(bundle))) {
          if (n.startsWith(`${path.basename(bundle)}.old-`) || n.startsWith(".raze-trade-ui-update-")) {
            void fsp.rm(path.join(path.dirname(bundle), n), { recursive: true, force: true }).catch(() => {});
          }
        }
      }
      const tick = () => {
        void check();
        timer = setTimeout(tick, CHECK_EVERY_MS);
      };
      timer = setTimeout(tick, FIRST_CHECK_MS);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    /** "Restart to update". Resolves only on failure: on success the app exits. */
    async install() {
      if (status !== "ready" || !staged) return state();
      set({ status: "installing", error: null });
      try {
        await apply({ restart: true });
        applied = true;
        app.exit(0);
      } catch (e) {
        log(`update: install failed: ${e.message}`);
        // The old version is still in place: bring its server back.
        if (stopped) {
          stopped = false;
          await resume().catch(() => {});
        }
        set({ status: "ready", error: e.message });
      }
      return state();
    },
    /** On quit, after the server stopped: a downloaded update goes in (not a .deb, which asks for a password). */
    async applyOnQuit() {
      if (applied || status !== "ready" || !staged || kind === "deb") return;
      applied = true;
      try {
        await apply({ restart: false });
      } catch (e) {
        log(`update: install on quit failed: ${e.message}`);
      }
    },
    skip(v) {
      prefs.skipped = typeof v === "string" && v ? v : null;
      savePrefs();
      emit();
      return state();
    },
    setAuto(on) {
      prefs.auto = Boolean(on);
      savePrefs();
      emit();
      if (prefs.auto && status === "available") void download();
      return state();
    },
    manualUrl,
  };
}

module.exports = { createUpdater, detectKind, selfUpdateBlocker };
