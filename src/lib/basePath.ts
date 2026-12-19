/**
 * The path Trade UI is served under: none at the root of its host, or the
 * build's TRADE_UI_BASE_PATH (e.g. /demo on a site's domain). Next.js adds it
 * to its own links and router; the app's own URLs (fetch, WebSocket,
 * pushState, images from public/) go through these.
 */
export const BASE_PATH: string = process.env.NEXT_PUBLIC_BASE_PATH || "";

/** `/api/x` → `/demo/api/x` under a base path; anything else as it is. */
export function withBasePath(path: string): string {
  if (!BASE_PATH || !path.startsWith("/") || path.startsWith("//")) return path;
  if (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`)) return path;
  return `${BASE_PATH}${path}`;
}

/** `/demo/swap` → `/swap`: the app's own route of a browser path. */
export function stripBasePath(path: string): string {
  if (!BASE_PATH) return path;
  if (path === BASE_PATH) return "/";
  return path.startsWith(`${BASE_PATH}/`) ? path.slice(BASE_PATH.length) : path;
}

/** The app's route of the page the browser shows. */
export function currentPath(): string {
  return typeof window === "undefined" ? "/" : stripBasePath(window.location.pathname);
}

/** A fetch to this app's own API (same origin, under /api/). */
export function isOurApi(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    return u.origin === window.location.origin && u.pathname.includes("/api/");
  } catch {
    return false;
  }
}
