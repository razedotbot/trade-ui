/**
 * WebSocket proxies: the browser opens a same-origin socket, this server opens
 * the upstream one and splices the two. Credentials are added on this side.
 */
import http from "node:http";
import https from "node:https";
import { paced } from "./pace.mjs";

export function rejectUpgrade(socket, status, message) {
  try {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* ignore */ }
  try { socket.destroy(); } catch { /* ignore */ }
}

// Headers that describe the browser's hop, not the upstream request.
const DROP = new Set([
  "host", "cookie", "origin", "authorization", "x-api-key",
  "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "content-length",
]);

function forwardHeaders(req) {
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value == null || DROP.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  return headers;
}

/**
 * Open the upstream WebSocket and splice the two hops together. `track`
 * receives the upstream socket once the upgrade succeeded (so a lock can
 * close it); `allowed` is asked again at that moment.
 *
 * Over the key's rate (429) it waits its turn (pace.mjs): refused, the page
 * would fall back to one stream per channel, which asks and costs more.
 */
function connectUpgrade(socket, head, target, track, allowed = () => true, clientFilter = null) {
  const gone = new AbortController();
  socket.once("close", () => gone.abort());
  const refuse = (status, message) => rejectUpgrade(socket, status, message);
  paced(() => tryUpgrade(socket, head, target, track, allowed, clientFilter), { first: true, signal: gone.signal })
    .then(({ status, message }) => { if (status !== 101) refuse(status, message); }, () => refuse(502, "Bad Gateway"));
}

/** One try, resolved with the upstream's status: 101 and the hops are spliced;
 *  anything else and nothing was written to the browser. */
function tryUpgrade(socket, head, { secure, hostname, port, path, headers }, track, allowed, clientFilter) {
  let done;
  const answer = new Promise((resolve) => { done = resolve; });
  const upstream = (secure ? https : http).request({
    protocol: secure ? "https:" : "http:",
    hostname,
    port: port || (secure ? 443 : 80),
    path,
    method: "GET",
    headers,
    servername: secure ? hostname : undefined,
    timeout: 10_000,
  });

  let settled = false;
  const fail = (status, message) => {
    if (settled) return;
    settled = true;
    socket.off("close", closed);
    done({ status, message });
  };
  // The browser's hop closed (or a lock closed it) before the upstream answered.
  const closed = () => { fail(499, "Closed"); try { upstream.destroy(); } catch { /* ignore */ } };
  if (socket.destroyed) fail(499, "Closed");
  else socket.once("close", closed);
  upstream.on("timeout", () => {
    upstream.destroy();
    fail(504, "Gateway Timeout");
  });
  upstream.on("error", () => fail(502, "Bad Gateway"));
  // Not a 101: the upstream refused (401 without a valid key, 429, …). Relay
  // the status so the browser's socket fails fast and the client falls back.
  upstream.on("response", (res) => {
    res.resume();
    fail(res.statusCode || 502, res.statusMessage || "Bad Gateway");
  });
  upstream.on("upgrade", (res, upSocket, upHead) => {
    if (settled || socket.destroyed || !allowed()) {
      fail(499, "Closed");
      upSocket.destroy();
      try { socket.destroy(); } catch { /* ignore */ }
      return;
    }
    settled = true;
    socket.off("close", closed);
    done({ status: 101 });
    let out = "HTTP/1.1 101 Switching Protocols\r\n";
    const raw = res.rawHeaders || [];
    for (let i = 0; i < raw.length; i += 2) out += `${raw[i]}: ${raw[i + 1]}\r\n`;
    out += "\r\n";
    socket.write(out);
    if (upHead && upHead.length) socket.write(upHead);
    if (head && head.length && !clientFilter) upSocket.write(head);
    upSocket.setNoDelay(true);
    if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    upSocket.setTimeout(0);
    track?.(upSocket);
    // An error tears both hops down; a close only ends the other hop, so
    // whatever is still buffered (a Close frame) is flushed first.
    const destroyBoth = () => {
      try { upSocket.destroy(); } catch { /* ignore */ }
      try { socket.destroy(); } catch { /* ignore */ }
    };
    upSocket.on("error", destroyBoth);
    socket.on("error", destroyBoth);
    upSocket.on("close", () => { try { socket.end(); } catch { /* ignore */ } });
    socket.on("close", () => { try { upSocket.end(); } catch { /* ignore */ } });
    // The browser's side gone (the server's sockets stay half open): end ours,
    // so the socket closes now and not when the upstream next writes or pings.
    socket.on("end", () => { try { socket.end(); } catch { /* ignore */ } });
    upSocket.pipe(socket);
    if (clientFilter) {
      const filter = frameFilter(clientFilter, (buf) => upSocket.write(buf), destroyBoth);
      // A filter that holds frames back (the demo's) sends them through here later.
      clientFilter.attach?.((buf) => { if (!upSocket.destroyed) upSocket.write(buf); });
      if (head && head.length) filter(head);
      socket.on("data", filter);
    } else socket.pipe(upSocket);
  });
  upstream.end();
  return answer;
}

/**
 * The browser's WebSocket frames, checked one by one: a text message goes on
 * only when `accept(text, frame)` says so (it is dropped otherwise); control frames
 * go on as they are. Browsers mask and do not fragment the small JSON messages
 * the UI sends: a fragmented or oversized frame ends the connection.
 */
export function frameFilter(accept, forward, fail, maxFrame = 64 * 1024) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      if (buf[0] & 0x70) return fail(); // RSV bits: an extension nobody agreed to
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(maxFrame)) return fail();
        len = Number(big);
        at = 10;
      }
      if (!masked || len > maxFrame || !fin || opcode === 0x0 || opcode === 0x2) return fail();
      const total = at + 4 + len;
      if (buf.length < total) return;
      const frame = buf.subarray(0, total);
      buf = buf.subarray(total);
      if (opcode === 0x1) {
        const mask = frame.subarray(at, at + 4);
        const payload = Buffer.from(frame.subarray(at + 4));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        if (!accept(payload.toString("utf8"), Buffer.from(frame))) continue;
      }
      forward(Buffer.from(frame));
    }
  };
}

/** `/api/ws` → `${apiBase}/ws`: subscriptions in the query kept, the key added. */
export function proxyApiWs(config, req, socket, head, track, allowed, clientFilter = null) {
  let base;
  try {
    base = new URL(config.apiBase);
  } catch {
    rejectUpgrade(socket, 502, "Bad Gateway");
    return;
  }
  const params = new URLSearchParams();
  // Filtered (the demo): every subscription goes through the filter, none in the query.
  if (!clientFilter) try {
    new URL(req.url || "/", "http://local").searchParams.forEach((v, k) => {
      if (k !== "api_key" && k !== "apiKey") params.set(k, v);
    });
  } catch { /* ignore */ }
  const qs = params.toString();
  const headers = forwardHeaders(req);
  headers.host = base.host;
  if (config.apiKey) headers["x-api-key"] = config.apiKey;
  // Filtered frames must be readable: no compression (permessage-deflate).
  if (clientFilter) delete headers["sec-websocket-extensions"];
  connectUpgrade(socket, head, {
    secure: base.protocol === "https:",
    hostname: base.hostname,
    port: base.port,
    path: `${base.pathname.replace(/\/+$/, "")}/ws${qs ? `?${qs}` : ""}`,
    headers,
  }, track, allowed, clientFilter);
}

/** `/api/solana/ws` → the RPC's WebSocket; its URL, and any key in it, stays here. */
export function proxySolanaWs(config, req, socket, head, track, allowed) {
  let target;
  try {
    target = new URL(config.rpcWsUrl);
  } catch {
    rejectUpgrade(socket, 502, "Bad Gateway");
    return;
  }
  const headers = forwardHeaders(req);
  headers.host = target.host;
  connectUpgrade(socket, head, {
    secure: target.protocol === "wss:" || target.protocol === "https:",
    hostname: target.hostname,
    port: target.port,
    path: `${target.pathname || "/"}${target.search}`,
    headers,
  }, track, allowed);
}
