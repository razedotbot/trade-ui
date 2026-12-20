/**
 * Releases of Trade UI on GitHub: what the server (server/update.mjs) and the
 * desktop app (electron/update.cjs) read to know whether a newer version is
 * out, and which file of it fits this machine.
 *
 * A release is a published GitHub release of razedotbot/trade-ui, tagged
 * v<version>, made by .github/workflows/release.yml and published by
 * scripts/release.sh. Drafts are never seen: /releases/latest skips them.
 * Its CHANGELOG.md (at the tag) carries the English changelog the app shows,
 * and SHA256SUMS.txt the checksum of every file.
 *
 * Plain functions over `fetch`, no state: the callers keep the state.
 */

export const REPO = "razedotbot/trade-ui";
const API = `https://api.github.com/repos/${REPO}`;
const RAW = `https://raw.githubusercontent.com/${REPO}`;
const MAX_TEXT = 512 * 1024;

/** `0.5.10` > `0.5.9`; a pre-release (`1.0.0-beta.1`) is older than its release. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre = ""] = String(v).trim().replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i += 1) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

export const isNewer = (candidate, current) => compareVersions(candidate, current) > 0;

/** `SHA256SUMS.txt` → { file name: hex sha256 }. */
export function parseSums(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) out[m[2].trim()] = m[1].toLowerCase();
  }
  return out;
}

/**
 * The file of a release this desktop install updates from, by the names
 * electron-builder.yml gives them, or null.
 *
 * @param {{ platform: string, arch: string, kind: "nsis"|"portable"|"appimage"|"deb"|"tar"|"mac" }} target
 */
export function assetFor({ platform, arch, kind }) {
  if (platform === "win32" && kind === "nsis") return "raze-trade-ui-setup.exe";
  if (platform === "darwin" && kind === "mac") return `raze-trade-ui-mac-${arch === "arm64" ? "arm64" : "x64"}.zip`;
  if (platform === "linux" && kind === "appimage") {
    if (arch === "x64") return "raze-trade-ui-linux-x86_64.AppImage";
    if (arch === "arm64") return "raze-trade-ui-linux-arm64.AppImage";
  }
  if (platform === "linux" && kind === "deb" && arch === "x64") return "raze-trade-ui-linux-amd64.deb";
  return null;
}

/** The installer a person downloads by hand, for the "Download" button. */
export function manualAssetFor({ platform, arch, kind }) {
  if (platform === "win32") return kind === "portable" ? "raze-trade-ui-portable.exe" : "raze-trade-ui-setup.exe";
  if (platform === "darwin") return `raze-trade-ui-mac-${arch === "arm64" ? "arm64" : "x64"}.dmg`;
  if (platform === "linux") {
    if (kind === "deb") return "raze-trade-ui-linux-amd64.deb";
    if (kind === "tar") return "raze-trade-ui-linux-x64.tar.gz";
    return arch === "arm64" ? "raze-trade-ui-linux-arm64.AppImage" : "raze-trade-ui-linux-x86_64.AppImage";
  }
  return null;
}

async function getText(fetchImpl, url, accept, signal) {
  const r = await fetchImpl(url, {
    headers: { accept, "user-agent": "raze-trade-ui" },
    signal,
  });
  if (r.status === 404) return null;
  if (!r.ok) {
    const limited = r.status === 403 || r.status === 429;
    throw new Error(limited ? "GitHub is limiting requests from this address: try again later" : `GitHub answered ${r.status}`);
  }
  const text = await r.text();
  if (text.length > MAX_TEXT) throw new Error("GitHub's answer is too large");
  return text;
}

/**
 * The newest published release: its version, notes and files, and the
 * changelog at its tag (null where it has none). Null when nothing is out.
 *
 * @param {{ fetch?: typeof fetch, signal?: AbortSignal, api?: string, raw?: string }} [opts]
 */
export async function latestRelease({ fetch: fetchImpl = fetch, signal, api = API, raw = RAW } = {}) {
  const text = await getText(fetchImpl, `${api}/releases/latest`, "application/vnd.github+json", signal);
  if (!text) return null;
  const j = JSON.parse(text);
  const tag = String(j.tag_name || "");
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag) || j.draft) return null;
  const assets = {};
  for (const a of Array.isArray(j.assets) ? j.assets : []) {
    if (a && typeof a.name === "string" && typeof a.browser_download_url === "string") {
      assets[a.name] = { url: a.browser_download_url, size: Number(a.size) || 0 };
    }
  }
  const [changelog, sums] = await Promise.all([
    getText(fetchImpl, `${raw}/${tag}/CHANGELOG.md`, "text/plain", signal).catch(() => null),
    assets["SHA256SUMS.txt"]
      ? getText(fetchImpl, assets["SHA256SUMS.txt"].url, "text/plain", signal).then(parseSums).catch(() => ({}))
      : {},
  ]);
  return {
    version: tag.slice(1),
    tag,
    name: String(j.name || `Trade UI ${tag.slice(1)}`),
    notes: String(j.body || ""),
    url: String(j.html_url || `https://github.com/${REPO}/releases/tag/${tag}`),
    publishedAt: String(j.published_at || ""),
    changelog,
    assets,
    sums,
  };
}

/** What the browser is shown of a release (no download URLs it would not use). */
export function publicRelease(rel) {
  if (!rel) return null;
  const { version, tag, name, notes, url, publishedAt, changelog } = rel;
  return { version, tag, name, notes, url, publishedAt, changelog };
}
