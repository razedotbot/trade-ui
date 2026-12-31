/** The Raze API through this Trade UI's same-origin proxy (`/api/raze/*`). */
import { withBasePath } from "../lib/basePath";

/**
 * The API's envelope: `{"data": …}` on success (plus `"next"` on paged lists),
 * `{"error": {"code", "message"}}` with an HTTP status on failure.
 */
type Envelope<T> = {
  data?: T | null;
  next?: string | null;
  error?: { code?: string; message?: string } | null;
};

class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * GET an API route through the same-origin proxy (`/api/raze/*`, which adds
 * the key), e.g. `/tokens/sol/<mint>`. `nextCursor` is the page's `next`, to pass back as
 * `cursor`. The server lets a call over the key's rate wait up to 45 s for its
 * turn and gives the API 20 s to answer.
 */
export async function apiGet<T>(
  path: string,
  params: Record<string, string | number | boolean | undefined | null> = {},
  { timeout = 70_000 } = {},
): Promise<{ data: T; nextCursor: string | null; status: number; native?: unknown }> {
  const url = new URL(path.startsWith("http") ? path : `/api/raze${path.startsWith("/") ? path : `/${path}`}`,
    typeof window === "undefined" ? "http://127.0.0.1" : window.location.origin);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  const headers: Record<string, string> = { accept: "application/json" };

  let res: Response;
  try {
    res = await fetch(withBasePath(url.pathname) + url.search, {
      headers,
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
    });
  } catch (e) {
    const timedOut =
      e instanceof Error && (e.name === "TimeoutError" || /timed out/i.test(e.message));
    throw new ApiError(
      timedOut ? 504 : 502,
      timedOut ? "Upstream timed out" : (e instanceof Error ? e.message : "fetch failed"),
      timedOut ? "upstream_timeout" : "upstream_error",
    );
  }
  const json = await res.json().catch(() => null) as Envelope<T> | null;
  if (!json || typeof json !== "object") {
    throw new ApiError(res.status, `HTTP ${res.status}`, "bad_json");
  }
  if (!res.ok || json.error) {
    throw new ApiError(
      res.status,
      json.error?.message || `HTTP ${res.status}`,
      json.error?.code,
    );
  }
  if (json.data == null) {
    throw new ApiError(404, "Not found", "not_found");
  }
  // `/holdings` carries the chain's coin beside the rows.
  const native = (json as unknown as Record<string, unknown>).native;
  return { data: json.data, nextCursor: json.next ?? null, status: res.status, native };
}

export function imageSrc(path: string | null | undefined): string | null {
  if (!path) return null;
  if (
    path.startsWith("http://") ||
    path.startsWith("https://") ||
    path.startsWith("data:")
  ) {
    return path;
  }
  // Already rewritten (REST + WS both flow through here).
  if (path.startsWith(withBasePath("/api/raze/"))) return path;
  if (path.startsWith("/api/raze/") || path === "/api/raze") return withBasePath(path);
  // A relative API path, through the same-origin proxy.
  const rel = path.startsWith("/") ? path : `/${path}`;
  return withBasePath(`/api/raze${rel}`);
}
