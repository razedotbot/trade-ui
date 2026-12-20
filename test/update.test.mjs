/**
 * Updates: the release logic (server/release.mjs), a server's checker
 * (server/update.mjs, GET /api/update) and the desktop updater
 * (electron/update.cjs), the last one end to end as a Linux AppImage against
 * a local server playing GitHub: download, checksum, swap, restart.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { assetFor, compareVersions, isNewer, latestRelease, manualAssetFor, parseSums } from "../server/release.mjs";
import { createUpdates, installKind } from "../server/update.mjs";

const require = createRequire(import.meta.url);
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** A GitHub stand-in: /releases/latest, the tag's CHANGELOG.md, the assets. */
function fakeGitHub({ version = "0.7.0", files = {}, sums, draft = false, latestStatus = 200 } = {}) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    const base = `http://127.0.0.1:${srv.address().port}`;
    if (req.url === "/repo/releases/latest") {
      if (latestStatus !== 200) { res.writeHead(latestStatus); return res.end("{}"); }
      const names = [...Object.keys(files), "SHA256SUMS.txt"];
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        tag_name: `v${version}`, name: `Trade UI ${version}`, draft, body: "## Notes\n- one",
        html_url: `https://github.com/razedotbot/trade-ui/releases/tag/v${version}`,
        published_at: "2026-12-20T10:00:00Z",
        assets: names.map((n) => ({ name: n, size: files[n]?.length ?? 0, browser_download_url: `${base}/dl/${n}` })),
      }));
    }
    if (req.url === `/raw/v${version}/CHANGELOG.md`) {
      res.writeHead(200);
      return res.end(`## ${version} · 2026-12-20 · Newer\nSummary.\n\n### A thing\nText.\n`);
    }
    if (req.url === "/dl/SHA256SUMS.txt") {
      res.writeHead(200);
      const text = sums ?? Object.entries(files).map(([n, b]) => `${sha256(b)}  ${n}`).join("\n");
      return res.end(`${text}\n`);
    }
    const m = /^\/dl\/(.+)$/.exec(req.url || "");
    if (m && files[m[1]]) {
      res.writeHead(200, { "content-length": files[m[1]].length });
      return res.end(files[m[1]]);
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${srv.address().port}`;
    resolve({ srv, seen, api: `${base}/repo`, raw: `${base}/raw`, close: () => new Promise((r) => srv.close(r)) });
  }));
}

describe("release logic", () => {
  test("versions compare by number, a pre-release before its release", () => {
    assert.equal(compareVersions("0.5.10", "0.5.9"), 1);
    assert.equal(compareVersions("v0.6.0", "0.6.0"), 0);
    assert.equal(compareVersions("1.0.0-beta.1", "1.0.0"), -1);
    assert.ok(isNewer("0.6.0", "0.5.5"));
    assert.ok(!isNewer("0.5.5", "0.5.5"));
  });

  test("SHA256SUMS.txt lines are read, others skipped", () => {
    const h = "a".repeat(64);
    assert.deepEqual(parseSums(`${h}  raze-trade-ui-setup.exe\n${h.toUpperCase()} *x.zip\njunk\n`), {
      "raze-trade-ui-setup.exe": h, "x.zip": h,
    });
  });

  test("each install updates from its own file, the others download by hand", () => {
    assert.equal(assetFor({ platform: "win32", arch: "x64", kind: "nsis" }), "raze-trade-ui-setup.exe");
    assert.equal(assetFor({ platform: "win32", arch: "x64", kind: "portable" }), null);
    assert.equal(assetFor({ platform: "darwin", arch: "arm64", kind: "mac" }), "raze-trade-ui-mac-arm64.zip");
    assert.equal(assetFor({ platform: "darwin", arch: "x64", kind: "mac" }), "raze-trade-ui-mac-x64.zip");
    assert.equal(assetFor({ platform: "linux", arch: "x64", kind: "appimage" }), "raze-trade-ui-linux-x86_64.AppImage");
    assert.equal(assetFor({ platform: "linux", arch: "arm64", kind: "appimage" }), "raze-trade-ui-linux-arm64.AppImage");
    assert.equal(assetFor({ platform: "linux", arch: "x64", kind: "deb" }), "raze-trade-ui-linux-amd64.deb");
    assert.equal(assetFor({ platform: "linux", arch: "x64", kind: "tar" }), null);
    assert.equal(manualAssetFor({ platform: "linux", arch: "x64", kind: "tar" }), "raze-trade-ui-linux-x64.tar.gz");
    assert.equal(manualAssetFor({ platform: "darwin", arch: "arm64", kind: "mac" }), "raze-trade-ui-mac-arm64.dmg");
  });

  test("the newest release comes with its changelog and checksums", async () => {
    const gh = await fakeGitHub({ files: { "a.AppImage": Buffer.from("x") } });
    try {
      const rel = await latestRelease({ api: gh.api, raw: gh.raw });
      assert.equal(rel.version, "0.7.0");
      assert.match(rel.changelog, /^## 0\.7\.0 · 2026-12-20 · Newer/);
      assert.equal(rel.sums["a.AppImage"], sha256(Buffer.from("x")));
      assert.ok(rel.assets["a.AppImage"].url.endsWith("/dl/a.AppImage"));
    } finally {
      await gh.close();
    }
  });

  test("no release, a draft, or GitHub's rate limit", async () => {
    let gh = await fakeGitHub({ latestStatus: 404 });
    assert.equal(await latestRelease({ api: gh.api, raw: gh.raw }), null);
    await gh.close();
    gh = await fakeGitHub({ draft: true });
    assert.equal(await latestRelease({ api: gh.api, raw: gh.raw }), null);
    await gh.close();
    gh = await fakeGitHub({ latestStatus: 403 });
    await assert.rejects(latestRelease({ api: gh.api, raw: gh.raw }), /limiting requests/);
    await gh.close();
  });
});

describe("a server's checker", () => {
  let gh;
  before(async () => { gh = await fakeGitHub(); });
  after(async () => { await gh.close(); });
  const env = () => ({ TRADE_UI_UPDATE_API: gh.api, TRADE_UI_UPDATE_RAW: gh.raw });
  const root = path.resolve(new URL("..", import.meta.url).pathname);

  test("finds the newer version, with the command for its install and this version's changelog", async () => {
    const u = createUpdates({ version: "0.6.0", root, config: {}, env: env(), install: { kind: "script", command: "curl … | sudo bash", url: "x" } });
    assert.equal(u.state().status, "idle");
    const s = await u.check();
    assert.equal(s.status, "available");
    assert.equal(s.latest.version, "0.7.0");
    assert.equal(s.latest.assets, undefined, "download URLs stay on the server");
    assert.equal(s.install.command, "curl … | sudo bash");
    assert.match(s.changelog, /^## 0\.6\.0 · /m, "CHANGELOG.md has this version's section");
  });

  test("the same version is the latest", async () => {
    const u = createUpdates({ version: "0.7.0", root, config: {}, env: env() });
    assert.equal((await u.check()).status, "latest");
  });

  test("off on the desktop, in the demo, and with TRADE_UI_UPDATE_CHECK=0", async () => {
    for (const [config, e] of [[{ desktop: true }, env()], [{ demo: true }, env()], [{}, { ...env(), TRADE_UI_UPDATE_CHECK: "0" }]]) {
      const u = createUpdates({ version: "0.6.0", root, config, env: e });
      assert.equal(u.enabled, false);
      assert.equal((await u.check()).status, "off");
    }
  });

  test("how this server was installed", () => {
    assert.equal(installKind("/opt/trade-ui/app", { exists: () => false }).kind, "script");
    assert.match(installKind("/opt/trade-ui/app", { exists: () => false }).command, /install\.sh \| sudo bash$/);
    assert.equal(installKind("/app", { exists: (p) => p === "/.dockerenv" }).kind, "docker");
    assert.equal(installKind("/home/me/trade-ui", { exists: (p) => p === "/home/me/trade-ui/.git" }).kind, "source");
    assert.equal(installKind("/srv/tui", { exists: () => false }).command, null);
  });
});

describe("the desktop updater (Linux AppImage)", () => {
  const { createUpdater } = require("../electron/update.cjs");
  let dir, gh, saved;
  const NEW = Buffer.from("#!/bin/sh\necho new version\n");

  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "trade-ui-update-"));
    saved = { ...process.env };
  });
  after(async () => {
    for (const k of ["APPIMAGE", "TRADE_UI_UPDATE_API", "TRADE_UI_UPDATE_RAW"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  function fakeApp(userData) {
    const calls = { relaunch: [], exit: [] };
    return {
      calls,
      isPackaged: true,
      getVersion: () => "0.6.0",
      getPath: () => userData,
      relaunch: (o) => calls.relaunch.push(o),
      exit: (c) => calls.exit.push(c),
    };
  }

  async function until(fn, ms = 5000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("timed out");
  }

  test("downloads, verifies, and on restart puts the new AppImage in place", { skip: process.platform !== "linux" }, async () => {
    gh = await fakeGitHub({ files: { [`raze-trade-ui-linux-${process.arch === "arm64" ? "arm64" : "x86_64"}.AppImage`]: NEW } });
    const appImage = path.join(dir, "Raze-Trade-UI.AppImage");
    await fs.writeFile(appImage, "old", { mode: 0o755 });
    Object.assign(process.env, { APPIMAGE: appImage, TRADE_UI_UPDATE_API: gh.api, TRADE_UI_UPDATE_RAW: gh.raw });
    const app = fakeApp(path.join(dir, "user1"));
    const states = [];
    let stopped = 0;
    const u = createUpdater({
      app,
      releases: () => import("../server/release.mjs"),
      beforeRestart: async () => { stopped += 1; },
      resume: async () => {},
      onState: (s) => states.push(s),
    });
    assert.equal(u.state().install.kind, "auto", "an AppImage updates in place, before and after a check");
    const s = await u.check({ manual: true });
    assert.equal(s.latest.version, "0.7.0");
    assert.equal(s.install.kind, "auto");
    assert.equal(s.install.how, "appimage");
    await until(() => u.state().status === "ready");
    assert.ok(states.some((x) => x.status === "downloading"), "progress was shown");
    assert.match(u.state().latest.changelog, /### A thing/);
    assert.equal(await fs.readFile(appImage, "utf8"), "old", "nothing replaced before the restart");

    await u.install();
    assert.equal(await fs.readFile(appImage, "utf8"), NEW.toString());
    assert.equal((await fs.stat(appImage)).mode & 0o777, 0o755);
    assert.deepEqual(app.calls.relaunch, [{ execPath: appImage, args: process.argv.slice(1) }]);
    assert.deepEqual(app.calls.exit, [0]);
    assert.equal(stopped, 1, "the server stopped before the restart");
    await gh.close();
  });

  test("a download that does not match SHA256SUMS.txt is thrown away", { skip: process.platform !== "linux" }, async () => {
    const name = `raze-trade-ui-linux-${process.arch === "arm64" ? "arm64" : "x86_64"}.AppImage`;
    gh = await fakeGitHub({ files: { [name]: NEW }, sums: `${"0".repeat(64)}  ${name}` });
    const appImage = path.join(dir, "Other.AppImage");
    await fs.writeFile(appImage, "old", { mode: 0o755 });
    Object.assign(process.env, { APPIMAGE: appImage, TRADE_UI_UPDATE_API: gh.api, TRADE_UI_UPDATE_RAW: gh.raw });
    const userData = path.join(dir, "user2");
    const app = fakeApp(userData);
    const u = createUpdater({ app, releases: () => import("../server/release.mjs"), beforeRestart: async () => {}, resume: async () => {}, onState: () => {} });
    await u.check({ manual: true });
    await until(() => u.state().status === "error");
    assert.match(u.state().error, /checksum/);
    assert.deepEqual(await fs.readdir(path.join(userData, "updates", "0.7.0")), [], "no file kept");
    await u.install();
    assert.equal(await fs.readFile(appImage, "utf8"), "old");
    assert.deepEqual(app.calls.exit, []);
    await gh.close();
  });

  test("automatic downloads off: it waits for the click; a skipped version is remembered", { skip: process.platform !== "linux" }, async () => {
    const name = `raze-trade-ui-linux-${process.arch === "arm64" ? "arm64" : "x86_64"}.AppImage`;
    gh = await fakeGitHub({ files: { [name]: NEW } });
    const appImage = path.join(dir, "Third.AppImage");
    await fs.writeFile(appImage, "old", { mode: 0o755 });
    Object.assign(process.env, { APPIMAGE: appImage, TRADE_UI_UPDATE_API: gh.api, TRADE_UI_UPDATE_RAW: gh.raw });
    const userData = path.join(dir, "user3");
    const make = () => createUpdater({ app: fakeApp(userData), releases: () => import("../server/release.mjs"), beforeRestart: async () => {}, resume: async () => {}, onState: () => {} });
    let u = make();
    u.setAuto(false);
    u.skip("0.7.0");
    await u.check({ manual: true });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(u.state().status, "available");
    u = make();
    assert.equal(u.state().auto, false);
    assert.equal(u.state().skipped, "0.7.0");
    await u.check({ manual: true });
    await u.download();
    await until(() => u.state().status === "ready");
    // At quit, a downloaded update goes in without restarting.
    await u.applyOnQuit();
    assert.equal(await fs.readFile(appImage, "utf8"), NEW.toString());
    await gh.close();
  });
});
