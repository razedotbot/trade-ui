/**
 * Updates of a self-hosted server (`node server.mjs`, Docker, install.sh): a
 * little after start and then every hour, the server asks GitHub for the
 * newest release (server/release.mjs) and keeps what it found. The browser
 * reads it from `GET /api/update`, shows the new version's changelog and
 * the command that updates this kind of install; nothing is downloaded or
 * replaced here (a server is updated by whoever runs it, and an update stops
 * the orders until the vault is unlocked again).
 *
 * The desktop app updates itself from its main process (electron/update.cjs)
 * and the public demo never asks: in both this checker stays off. So does a
 * server with TRADE_UI_UPDATE_CHECK=0.
 *
 * `GET /api/update` also carries this version's own CHANGELOG.md, for the
 * What's new window after an update.
 */
import fs from "node:fs";
import path from "node:path";
import { isNewer, latestRelease, publicRelease, REPO } from "./release.mjs";

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 60 * 60_000;

/**
 * How this server was installed, and the command that updates it.
 * @returns {{ kind: "script"|"docker"|"source"|"bundle", command: string|null, url: string }}
 */
export function installKind(root, { exists = fs.existsSync } = {}) {
  const releases = `https://github.com/${REPO}/releases/latest`;
  if (root.startsWith("/opt/trade-ui/")) {
    return {
      kind: "script",
      command: `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install.sh | sudo bash`,
      url: releases,
    };
  }
  if (exists("/.dockerenv")) {
    return { kind: "docker", command: "git pull && docker compose up -d --build", url: releases };
  }
  if (exists(path.join(root, ".git"))) {
    return { kind: "source", command: "git pull && npm ci && npm run build", url: releases };
  }
  return { kind: "bundle", command: null, url: releases };
}

/**
 * @param {{ version: string, root: string, config: { desktop?: boolean, demo?: boolean },
 *   env?: Record<string, string|undefined>, fetch?: typeof fetch, now?: () => number,
 *   install?: ReturnType<typeof installKind> }} deps
 */
export function createUpdates({ version, root, config, env = process.env, fetch: fetchImpl = fetch, now = Date.now, install }) {
  const enabled = !config.desktop && !config.demo && !["0", "off", "false", "no"].includes(String(env.TRADE_UI_UPDATE_CHECK || "").trim().toLowerCase());
  const how = install ?? installKind(root);
  let changelog = null;
  try {
    changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  } catch { /* a checkout without it */ }

  let latest = null;
  let checkedAt = null;
  let error = null;
  let running = null;
  let timer = null;

  async function check() {
    if (!enabled) return state();
    if (!running) {
      running = (async () => {
        try {
          latest = await latestRelease({
            fetch: fetchImpl,
            signal: AbortSignal.timeout(20_000),
            api: env.TRADE_UI_UPDATE_API || undefined,
            raw: env.TRADE_UI_UPDATE_RAW || undefined,
          });
          error = null;
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        } finally {
          checkedAt = now();
          running = null;
        }
      })();
    }
    await running;
    return state();
  }

  function state() {
    const out = latest && isNewer(latest.version, version) ? publicRelease(latest) : null;
    let status = "latest";
    if (!enabled) status = "off";
    else if (running) status = "checking";
    else if (out) status = "available";
    else if (error) status = "error";
    else if (!checkedAt) status = "idle";
    return {
      mode: "server",
      current: version,
      status,
      latest: out,
      checkedAt,
      error,
      install: { kind: how.kind, command: how.command, url: out?.url ?? how.url },
      changelog,
    };
  }

  return {
    enabled,
    state,
    check,
    start() {
      if (!enabled || timer) return;
      const tick = () => {
        void check();
        timer = setTimeout(tick, CHECK_EVERY_MS);
        timer.unref?.();
      };
      timer = setTimeout(tick, FIRST_CHECK_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
