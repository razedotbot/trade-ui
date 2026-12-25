/**
 * Demo mode (server/demo.mjs) through the real gate, under a base path: no
 * vault and no session, every write refused with `demo`, only the API paths
 * and WebSocket channels the UI uses, and a limit per visitor address.
 * Next.js is a handler that answers "next" ("next gated" with the gate's
 * secret); one local server plays the API (REST and WebSocket, which echoes).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../server/config.mjs";
import { createGate, GATE_HEADER } from "../server/gate.mjs";
import { Auth } from "../server/auth.mjs";
import { Vault } from "../server/vault.mjs";
import { createDemo, networkKey, parseDemoTracked, visitorKey } from "../server/demo.mjs";
import { frameFilter } from "../server/ws-proxy.mjs";

const SECRET = "gate-secret-for-tests";
let dir, server, base, upstream, upSeen = [], vault;
const sockets = new Set();
const upHeaders = [];

function listen(srv) {
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv.address().port)));
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "trade-ui-demo-"));
  upstream = http.createServer((req, res) => res.end("{}"));
  // The API's WebSocket: answers the upgrade, then records and echoes what reaches it.
  upstream.on("upgrade", (req, socket) => {
    sockets.add(socket);
    upHeaders.push(req.headers);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (d) => upSeen.push(d));
  });
  const upPort = await listen(upstream);
  const env = {
    RAZE_API_KEY: "k_demo",
    RAZE_API_BASE: `http://127.0.0.1:${upPort}`,
    TRADE_UI_DATA_DIR: dir,
    TRADE_UI_DEMO: "1",
    TRADE_UI_BASE_PATH: "/demo",
    TRADE_UI_DEMO_TRACKED: "Big trader:sol:So1aAddr,Base bot:base|bsc:0xABC0000000000000000000000000000000000001",
    TRADE_UI_DEMO_RPS: "0.01", // nothing comes back while a test runs, however slow the machine
    TRADE_UI_DEMO_BURST: "30",
    TRADE_UI_DEMO_SOCKETS: "2",
    TRADE_UI_DEMO_SUBSCRIPTIONS: "2",
  };
  const config = loadConfig({ root: dir, argv: [], env });
  vault = new Vault({ dir, kdf: { N: 1 << 10, r: 8, p: 1 } });
  const auth = new Auth({ vault, onLock: () => {} });
  const launch = { catalog: async (chain) => ({ chains: [{ id: chain || "sol" }] }) };
  const quotes = {
    quote: async () => ({ status: 200, body: { outAmount: "1", quoteToken: "q" } }),
    stream: async (params, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: quote\ndata: {}\n\n");
      await new Promise((r) => res.once("close", r));
      return null;
    },
  };
  const evm = { quote: quotes.quote, balance: async (chain, owner, token) => ({ raw: owner ? "1" : null, decimals: 18, chain, token }) };
  const demo = createDemo({ config, version: "test", launch, quotes, evm });
  const next = (req, res) => res.end(req.headers[GATE_HEADER] === SECRET ? "next gated" : "next");
  const gate = createGate({ config, auth, api: demo.api, next, secret: SECRET, demo });
  server = http.createServer((req, res) => void gate.onRequest(req, res));
  server.on("upgrade", gate.onUpgrade);
  base = `http://127.0.0.1:${await listen(server)}`;
});

after(async () => {
  for (const s of sockets) s.destroy();
  server.closeAllConnections?.();
  upstream.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await new Promise((r) => upstream.close(r));
  await fs.rm(dir, { recursive: true, force: true });
});

/** The session cookie a visitor gets by opening a page of the demo. */
const cookies = new Map();
async function pageCookie(ip) {
  if (cookies.has(ip)) return cookies.get(ip);
  const r = await fetch(`${base}/demo/trenches`, { headers: { "x-forwarded-for": ip, "sec-fetch-dest": "document", accept: "text/html" } });
  const c = (r.headers.get("set-cookie") || "").split(";")[0];
  cookies.set(ip, c);
  return c;
}

/**
 * A request from its own visitor address (the proxy's X-Forwarded-For), with
 * the cookie its page gave it (`cookie: null`: none), from the page's origin.
 */
async function call(p, { method = "GET", ip = "203.0.113.1", body, cookie, headers: extra = {} } = {}) {
  const headers = { "x-forwarded-for": ip, "sec-fetch-site": "same-origin", ...extra };
  const c = cookie === undefined ? await pageCookie(ip) : cookie;
  if (c) headers.cookie = c;
  if (method !== "GET") Object.assign(headers, { "x-trade-ui": "1", "content-type": "application/json" });
  return fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

test("only the base path is served, the app's routes see it without the prefix", async () => {
  assert.equal((await call("/")).status, 404);
  assert.equal((await call("/api/auth/status")).status, 404);
  assert.equal(await (await call("/demo/trenches")).text(), "next");
  const s = await (await call("/demo/api/auth/status", { ip: "203.0.113.2" })).json();
  assert.equal(s.demo, true);
  assert.equal(s.unlocked, true);
  assert.equal(s.initialized, true);
});

test("no vault: nothing is created, every write and wallet route is refused with `demo`", async () => {
  const ip = "203.0.113.3";
  for (const [method, p] of [
    ["POST", "/demo/api/auth/setup"], ["POST", "/demo/api/auth/unlock"], ["POST", "/demo/api/wallets/generate"],
    ["POST", "/demo/api/wallets/import"], ["POST", "/demo/api/wallets/w_0123456789abcdef/swap"],
    ["POST", "/demo/api/orders"], ["POST", "/demo/api/alerts"], ["POST", "/demo/api/tracked"],
    ["POST", "/demo/api/launch"], ["POST", "/demo/api/launch/image"], ["GET", "/demo/api/evm/balance?chain=base&owner=0x1"],
  ]) {
    const r = await call(p, { method, ip, body: method === "POST" ? { password: "x".repeat(12), setupToken: "x" } : undefined });
    assert.equal(r.status, 403, `${method} ${p}`);
    assert.equal((await r.json()).error.code, "demo", `${method} ${p}`);
  }
  assert.equal(await vault.initialized(), false);
  assert.deepEqual(await (await call("/demo/api/wallets", { ip })).json(), { wallets: [] });
  assert.deepEqual((await (await call("/demo/api/orders", { ip })).json()).orders, []);
  assert.deepEqual((await (await call("/demo/api/alerts", { ip })).json()).alerts, []);
  const tracked = (await (await call("/demo/api/tracked", { ip })).json()).tracked;
  assert.deepEqual(tracked.map((t) => [t.label, t.family, t.chains, t.address]), [
    ["Big trader", "sol", ["sol"], "So1aAddr"],
    ["Base bot", "evm", ["base", "bsc"], "0xabc0000000000000000000000000000000000001"],
  ]);
  assert.equal((await (await call("/demo/api/swap/quote?inputMint=a&outputMint=b&amount=1", { ip })).json()).quoteToken, "q");
  assert.equal((await (await call("/demo/api/launch?chain=sol", { ip })).json()).data.chains[0].id, "sol");
  // A token's decimals, for an EVM quote; never a wallet's balance.
  assert.deepEqual(await (await call("/demo/api/evm/balance?chain=base&owner=&token=native", { ip })).json(), { raw: null, decimals: 18, chain: "base", token: "native" });
});

test("the proxies: GET on the API paths the UI reads, no session, nothing else", async () => {
  const ip = "203.0.113.4";
  assert.equal(await (await call("/demo/api/raze/tokens/sol/abc", { ip })).text(), "next gated");
  assert.equal(await (await call("/demo/api/raze/prices", { ip })).text(), "next gated");
  assert.equal(await (await call("/demo/api/swap/venues", { ip })).text(), "next gated");
  for (const p of ["/demo/api/raze/keys", "/demo/api/raze/account/usage", "/demo/api/solana/rpc", "/demo/api/raze"]) {
    const r = await call(p, { ip });
    assert.equal(r.status, 403, p);
  }
  assert.equal((await call("/demo/api/raze/tokens/sol/abc", { method: "POST", ip, body: {} })).status, 403);
});

test("a visitor over the limit gets 429; another address is not slowed", async () => {
  const ip = "203.0.113.5";
  let limited = 0;
  for (let i = 0; i < 40; i++) if ((await call("/demo/api/raze/prices", { ip })).status === 429) limited++;
  assert.ok(limited >= 9, `limited ${limited}`);
  assert.equal((await call("/demo/api/raze/prices", { ip: "203.0.113.6" })).status, 200);
  // X-Forwarded-For's last entry is the proxy's: a forged first entry changes nothing.
  assert.equal((await call("/demo/api/raze/prices", { ip: `198.51.100.9, ${ip}` })).status, 429);
});

/** A browser's frame: masked text. */
function frame(text, { fin = true, opcode = 1, mask = true } = {}) {
  const payload = Buffer.from(text);
  const key = Buffer.from([1, 2, 3, 4]);
  const head = [(fin ? 0x80 : 0) | opcode];
  if (payload.length < 126) head.push((mask ? 0x80 : 0) | payload.length);
  else head.push((mask ? 0x80 : 0) | 126, payload.length >> 8, payload.length & 255);
  const body = mask ? Buffer.from(payload.map((b, i) => b ^ key[i & 3])) : payload;
  return Buffer.concat([Buffer.from(head), mask ? key : Buffer.alloc(0), body]);
}

test("frameFilter: accepted messages pass byte for byte, others are dropped, odd frames end the socket", () => {
  const out = [];
  let failed = 0;
  const f = frameFilter((t) => JSON.parse(t).ok === true, (b) => out.push(b), () => failed++);
  const a = frame(JSON.stringify({ ok: true })), b = frame(JSON.stringify({ ok: false })), ping = frame("", { opcode: 9 });
  const all = Buffer.concat([a, b, ping]);
  // Split anywhere: the frames come out whole.
  f(all.subarray(0, 3));
  f(all.subarray(3, a.length + 5));
  f(all.subarray(a.length + 5));
  assert.deepEqual(out.map((x) => x.toString("hex")), [a.toString("hex"), ping.toString("hex")]);
  assert.equal(failed, 0);
  frameFilter(() => true, () => {}, () => failed++)(frame("x", { mask: false }));
  frameFilter(() => true, () => {}, () => failed++)(frame("x", { fin: false }));
  frameFilter(() => true, () => {}, () => failed++)(frame("x", { opcode: 2 }));
  const compressed = frame("x");
  compressed[0] |= 0x40;
  frameFilter(() => true, () => {}, () => failed++)(compressed);
  assert.equal(failed, 4);
});

/** A raw WebSocket handshake through the gate; resolves with the socket after the 101. */
async function openWs(p, ip, { cookie } = {}) {
  const c = cookie === undefined ? await pageCookie(ip) : cookie;
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(new URL(base).port), "127.0.0.1", () => {
      s.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nX-Forwarded-For: ${ip}\r\n`
        + (c ? `Cookie: ${c}\r\n` : "")
        + "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n\r\n");
    });
    sockets.add(s);
    s.once("data", (d) => {
      const status = Number(d.toString().split(" ")[1]);
      if (status === 101) resolve(s);
      else { s.destroy(); reject(new Error(String(status))); }
    });
    s.once("error", reject);
  });
}

test("the API WebSocket: the UI's channels only, a few subscriptions per visitor on all its sockets, a few sockets", async () => {
  upSeen = [];
  const ip = "203.0.113.7";
  const ws = await openWs("/demo/api/ws?channel=wallet&wallet=x", ip);
  for (const m of [
    { op: "subscribe", id: "1", channel: "prices" },
    { op: "subscribe", id: "2", channel: "firehose" },
    { op: "subscribe", id: "3", channel: "trades", chain: "sol", token: "t" },
    { op: "subscribe", id: "4", channel: "token", chain: "sol", token: "t" },
    { op: "unsubscribe", id: "1" },
    { op: "subscribe", id: "5", channel: "candles", chain: "sol", token: "t" },
  ]) ws.write(frame(JSON.stringify(m)));
  ws.write(frame("not json"));
  await new Promise((r) => setTimeout(r, 200));
  const seen = [];
  frameFilter((t) => { seen.push(JSON.parse(t)); return true; }, () => {}, () => assert.fail("bad frame"))(Buffer.concat(upSeen));
  // firehose: not a channel of the UI; 4: over the cap of 2, it waits for room, which
  // the unsubscription of 1 makes; 5 waits behind it. The query's subscription is not passed on.
  assert.deepEqual(seen.map((m) => `${m.op}:${m.id}`), ["subscribe:1", "subscribe:3", "unsubscribe:1", "subscribe:4"]);
  // Browsers offer compression: the upstream is never asked for it, so frames stay readable.
  assert.ok(upHeaders.length > 0 && upHeaders.every((h) => !("sec-websocket-extensions" in h)));
  // Two sockets per visitor in this config: the third is refused, another visitor is not.
  const second = await openWs("/demo/api/ws", ip);
  await assert.rejects(openWs("/demo/api/ws", ip), /429/);
  const other = await openWs("/demo/api/ws", "203.0.113.8");
  // The cap is the visitor's, not the socket's: the second socket gets no more
  // until the first one closes (a reloaded page's socket while the old one closes).
  upSeen = [];
  second.write(frame(JSON.stringify({ op: "subscribe", id: "6", channel: "prices" })));
  other.write(frame(JSON.stringify({ op: "subscribe", id: "7", channel: "prices" })));
  await new Promise((r) => setTimeout(r, 150));
  const ids = () => {
    const out = [];
    frameFilter((t) => { out.push(JSON.parse(t).id); return true; }, () => {}, () => assert.fail("bad frame"))(Buffer.concat(upSeen));
    return out;
  };
  assert.deepEqual(ids(), ["7"], "the visitor's two are on its first socket");
  ws.destroy();
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(ids().sort(), ["6", "7"], "the first socket closed: the second's subscription goes on");
  // The RPC's socket is not in the demo.
  await assert.rejects(openWs("/demo/api/solana/ws", "203.0.113.9"), /403/);
  for (const s of [ws, second, other]) s.destroy();
});

test("a script without the page's cookie gets nothing: no proxy, no API route, no socket", async () => {
  const ip = "203.0.113.20";
  for (const p of ["/demo/api/raze/prices", "/demo/api/raze/tokens/sol/abc", "/demo/api/swap/venues", "/demo/api/swap/quote?amount=1", "/demo/api/launch?chain=sol", "/demo/api/tracked"]) {
    const r = await call(p, { ip, cookie: null });
    assert.equal(r.status, 403, p);
    assert.equal((await r.json()).error.code, "demo_session", p);
  }
  await assert.rejects(openWs("/demo/api/ws", ip, { cookie: null }), /403/);
  // Another visitor's cookie, or one with its expiry pushed out, is no use either.
  const theirs = await pageCookie("203.0.113.21");
  assert.equal((await call("/demo/api/raze/prices", { ip, cookie: theirs })).status, 403);
  const [name, value] = theirs.split("=");
  const [, sig] = value.split(".");
  assert.equal((await call("/demo/api/raze/prices", { ip: "203.0.113.21", cookie: `${name}=${Date.now() + 864e5}.${sig}` })).status, 403);
  // Only the page starts a session: the auth status answers without a cookie
  // (\`session: false\`, so the page loads again) and sets none.
  const st = await call("/demo/api/auth/status", { ip: "203.0.113.22", cookie: null });
  assert.equal(st.status, 200);
  assert.equal((await st.json()).session, false);
  assert.equal(st.headers.get("set-cookie"), null, "no cookie from a bare GET of the auth status");
  // With the page's cookie it renews it.
  const own = await pageCookie("203.0.113.22");
  const renewed = await call("/demo/api/auth/status", { ip: "203.0.113.22", cookie: own });
  assert.equal((await renewed.json()).session, true);
  assert.match(renewed.headers.get("set-cookie") || "", /HttpOnly; SameSite=Strict/);
  const fresh = (renewed.headers.get("set-cookie") || "").split(";")[0];
  assert.equal(await (await call("/demo/api/raze/prices", { ip: "203.0.113.22", cookie: fresh })).text(), "next gated");
  // Static files and the like get no cookie: only pages do.
  const asset = await fetch(`${base}/demo/_next/static/x.js`, { headers: { "x-forwarded-for": ip, "sec-fetch-dest": "script" } });
  assert.equal(asset.headers.get("set-cookie"), null);
});

test("calls come from the demo's own page only (Sec-Fetch-Site, Origin)", async () => {
  const ip = "203.0.113.23";
  for (const headers of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "none" }, { origin: "https://elsewhere.example" }]) {
    const r = await call("/demo/api/raze/prices", { ip, headers });
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.equal((await r.json()).error.code, "cross_site");
  }
  assert.equal((await call("/demo/api/raze/prices", { ip })).status, 200);
});

test("an IPv6 /64 is one visitor: rotating addresses inside it does not raise the limit", async () => {
  let limited = 0;
  for (let i = 0; i < 40; i++) {
    if ((await call("/demo/api/raze/prices", { ip: `2001:db8:5:6::${(i + 1).toString(16)}` })).status === 429) limited++;
  }
  assert.ok(limited >= 9, `limited ${limited}`);
  assert.equal((await call("/demo/api/raze/prices", { ip: "2001:db8:5:7::1" })).status, 200, "the next /64 is another visitor (a carrier's next device)");
  assert.equal(visitorKey("2001:DB8:5:6:aaaa:bbbb:cccc:dddd"), "2001:db8:5:6::/64");
  assert.equal(visitorKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(visitorKey("::ffff:198.51.100.7"), "198.51.100.7");
  assert.equal(visitorKey("198.51.100.7"), "198.51.100.7");
  assert.equal(networkKey("2001:DB8:5:6:aaaa:bbbb:cccc:dddd"), "2001:db8:5::/48");
  assert.equal(networkKey("2001:db8::1"), "2001:db8:0::/48");
  assert.equal(networkKey("198.51.100.7"), null);
  assert.equal(networkKey("::ffff:198.51.100.7"), null);
});

/** createDemo alone, with its own limits; fake requests and responses. */
function bareDemo(limits, { tracked = "" } = {}) {
  const config = loadConfig({ root: dir, argv: [], env: { RAZE_API_KEY: "k", TRADE_UI_DATA_DIR: dir, TRADE_UI_DEMO: "1", TRADE_UI_BASE_PATH: "/demo", TRADE_UI_DEMO_TRACKED: tracked } });
  const demo = createDemo({ config: { ...config, demoLimits: { ...config.demoLimits, ...limits } }, version: "t", launch: { catalog: async () => ({}) } });
  const res = () => {
    const r = { status: 0, headers: {}, closers: [], body: "" };
    r.writeHead = (st, h) => { r.status = st; Object.assign(r.headers, h); return r; };
    r.end = (b) => { r.body = String(b ?? ""); };
    r.write = () => true;
    r.destroyed = false;
    r.appendHeader = (k, v) => { r.headers[k] = v; };
    r.setHeader = r.appendHeader;
    r.once = (ev, fn) => { if (ev === "close") r.closers.push(fn); };
    return r;
  };
  const req = (ip, extra = {}) => ({ socket: { remoteAddress: ip }, headers: { "sec-fetch-site": "same-origin", ...extra }, method: "GET" });
  const visitor = (ip) => {
    const p = res();
    demo.page({ ...req(ip), headers: { "sec-fetch-dest": "document" } }, p);
    const cookie = String(p.headers["set-cookie"]).split(";")[0];
    return () => req(ip, { cookie });
  };
  return { demo, res, visitor };
}

test("a ceiling for every visitor together, and a cap on how many visitors are tracked", () => {
  const g = bareDemo({ rps: 100, burst: 100, globalRps: 0.001, globalBurst: 5 });
  const codes = [];
  for (let i = 0; i < 8; i++) {
    const r = g.res();
    g.demo.refuseProxy(g.visitor(`198.51.100.${i + 1}`)(), r, "/api/raze/prices");
    codes.push(r.status || 200);
  }
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 503, 503, 503]);
  const v = bareDemo({ visitors: 3 });
  const seen = [];
  for (let i = 0; i < 5; i++) {
    const r = v.res();
    v.demo.refuseProxy(v.visitor(`192.0.2.${i + 1}`)(), r, "/api/raze/prices");
    seen.push(r.status || 200);
  }
  assert.deepEqual(seen, [200, 200, 200, 429, 429], "a fourth visitor while three are in use");
  assert.equal(v.demo.visitors, 3);
});

test("a visitor joins the table of limits only once everyone's ceiling has room", () => {
  const g = bareDemo({ rps: 100, burst: 100, globalRps: 0.001, globalBurst: 3, visitors: 10 });
  const codes = [];
  for (let i = 0; i < 30; i++) {
    const r = g.res();
    g.demo.refuseProxy(g.visitor(`2001:db8:${(i + 1).toString(16)}::1`)(), r, "/api/raze/prices");
    codes.push(r.status || 200);
  }
  assert.deepEqual(codes.slice(0, 4), [200, 200, 200, 503]);
  assert.equal(g.demo.visitors, 3, "the visitors refused for the ceiling take no room in the table");
  // A socket, too: refused for the ceiling, it adds no one.
  assert.equal(g.demo.takeSocket(g.visitor("192.0.2.99")(), { end() {}, destroy() {} }), 429);
  assert.equal(g.demo.visitors, 3);
});

test("an IPv6 /48 shares a looser total: ten times one visitor's requests, sockets and subscriptions", () => {
  const d = bareDemo({ rps: 0.001, burst: 2, network: 3, globalRps: 1000, globalBurst: 1000, sockets: 1, subscriptions: 2 });
  const call = (ip) => {
    const r = d.res();
    d.demo.refuseProxy(d.visitor(ip)(), r, "/api/raze/prices");
    return r.status || 200;
  };
  // Three /64s of one /48: two calls each (the visitor's burst), six in all (the network's).
  assert.deepEqual([call("2001:db8:7:1::1"), call("2001:db8:7:1::2"), call("2001:db8:7:1::3")], [200, 200, 429], "one /64 is one visitor");
  assert.deepEqual([call("2001:db8:7:2::1"), call("2001:db8:7:2::1"), call("2001:db8:7:3::1"), call("2001:db8:7:3::1")], [200, 200, 200, 200], "another /64 of the /48 is another visitor");
  const before = d.demo.visitors;
  assert.equal(call("2001:db8:7:4::1"), 429, "the /48's total is spent");
  assert.equal(d.demo.visitors, before, "refused for its network, a visitor takes no room in the table");
  assert.equal(call("2001:db8:8:1::1"), 200, "another /48");
  assert.equal(call("198.51.100.80"), 200, "IPv4: no network limit");
  // Sockets: one per /64, three per /48.
  const sock = { end() {}, destroy() {} };
  const s = ["2001:db8:9:1::1", "2001:db8:9:2::1", "2001:db8:9:3::1", "2001:db8:9:4::1"].map((ip) => d.demo.takeSocket(d.visitor(ip)(), sock));
  assert.deepEqual(s.map((x) => typeof x === "function" ? "open" : x), ["open", "open", "open", 429]);
  for (const x of s) if (typeof x === "function") x();
  // Subscriptions: two per /64, six per /48.
  const sub = (ip, id) => d.demo.messageFilter(d.visitor(ip)())(JSON.stringify({ op: "subscribe", id, channel: "prices" }), Buffer.from(id));
  const got = [];
  for (const n of [1, 2, 3, 4]) for (const id of ["a", "b", "c"]) got.push(sub(`2001:db8:a:${n}::1`, `${id}${n}`));
  assert.deepEqual(got, [true, true, false, true, true, false, true, true, false, false, false, false]);
});

test("the API WebSocket: \`wallet\` only for the tracker's wallets, every subscription counted for the visitor", () => {
  const d = bareDemo({ subscriptions: 3 }, { tracked: "Big:sol:So1aAddr,Bot:base:0xABC0000000000000000000000000000000000001" });
  const ask = d.visitor("198.51.100.60");
  const f1 = d.demo.messageFilter(ask());
  const f2 = d.demo.messageFilter(ask());
  const sub = (f, id, extra) => f(JSON.stringify({ op: "subscribe", id, ...extra }), Buffer.from(id));
  assert.equal(sub(f1, "w1", { channel: "wallet", chain: "sol", wallet: "So1aAddr" }), true);
  assert.equal(sub(f1, "w2", { channel: "wallet", chain: "base", wallet: "0xabc0000000000000000000000000000000000001", balances: true }), true);
  assert.equal(sub(f1, "w3", { channel: "wallet", chain: "sol", wallet: "SomeoneElse111" }), false, "a wallet the tracker does not show");
  assert.equal(sub(f1, "w4", { channel: "wallet", chain: "sol" }), false);
  assert.equal(sub(f2, "p1", { channel: "prices" }), true);
  assert.equal(sub(f2, "p2", { channel: "trending", chain: "sol" }), false, "3 for the visitor, on its two sockets");
  assert.equal(sub(f1, "t1", { channel: "trades", chain: "sol", token: "x" }), false);
  // Another visitor is not affected.
  assert.equal(sub(d.demo.messageFilter(d.visitor("198.51.100.61")()), "p1", { channel: "prices" }), true);
});

test("the API WebSocket: a subscription needs a string id, so each one is counted", () => {
  const d = bareDemo({ subscriptions: 3 });
  const ask = d.visitor("198.51.100.65");
  for (const extra of [{}, { id: null }, { id: true }, { id: {} }, { id: [] }, { id: 7 }, { id: "" }, { id: "x".repeat(257) }]) {
    const f = d.demo.messageFilter(ask());
    let passed = 0;
    for (let i = 0; i < 10; i++) if (f(JSON.stringify({ op: "subscribe", channel: "prices", ...extra }), Buffer.from("x"))) passed++;
    assert.equal(passed, 0, JSON.stringify(extra));
    f.release();
  }
  const f = d.demo.messageFilter(ask());
  let passed = 0;
  for (let i = 0; i < 10; i++) if (f(JSON.stringify({ op: "subscribe", id: `p${i}`, channel: "prices" }), Buffer.from("x"))) passed++;
  assert.equal(passed, 3, "distinct string ids stop at the cap");
  assert.equal(f(JSON.stringify({ op: "unsubscribe" })), false);
  assert.equal(f(JSON.stringify({ op: "unsubscribe", id: "p0" })), true);
});

test("a demo WebSocket closes when its session ends; a renewed session keeps it open", async () => {
  // A session of 0.3 s.
  const d = bareDemo({ sessionMinutes: 0.005 });
  const sock = () => {
    const s = { ended: null, destroyed: false };
    s.end = (b) => { s.ended = b; };
    s.destroy = () => { s.destroyed = true; };
    return s;
  };
  const ask = d.visitor("198.51.100.70");
  const a = sock();
  const release = d.demo.takeSocket(ask(), a);
  assert.equal(typeof release, "function");
  const b = sock();
  const ask2 = d.visitor("198.51.100.71");
  const release2 = d.demo.takeSocket(ask2(), b);
  // Visitor 2's page renews its session (its auth status, every few minutes).
  await new Promise((r) => setTimeout(r, 200));
  const st = d.res();
  await d.demo.api(ask2(), st, "/api/auth/status");
  assert.equal(JSON.parse(st.body).session, true);
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(a.ended, "the session ended: the socket got a close frame");
  assert.equal(a.ended.readUInt16BE(2), 1008);
  assert.equal(b.ended, null, "renewed: still open");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(b.ended, "and closed once the renewed session ended too");
  release();
  release2();
  // The cookie is checked again at the reconnection: an ended one gets no socket.
  assert.equal(d.demo.takeSocket(ask(), sock()), 403);
});

test("two SSE streams per visitor by default (the proxy shares 12 upstream)", () => {
  const config = loadConfig({ root: dir, argv: [], env: { RAZE_API_KEY: "k", TRADE_UI_DATA_DIR: dir, TRADE_UI_DEMO: "1" } });
  assert.equal(config.demoLimits.streams, 2);
  assert.equal(config.demoLimits.streamsTotal, 12);
  assert.ok(config.demoLimits.rps <= 2 && config.demoLimits.burst <= 60, "about what one person browsing needs");
  const d = bareDemo({});
  const ask = d.visitor("198.51.100.50");
  const codes = [];
  for (let i = 0; i < 3; i++) {
    const r = d.res();
    d.demo.refuseProxy(ask(), r, "/api/raze/stream/prices");
    codes.push(r.status || 200);
  }
  assert.deepEqual(codes, [200, 200, 429]);
  // The demo's own event stream costs nothing upstream: a page change (the old
  // one not closed yet) or a few tabs are not refused.
  const ev = [];
  const open = [];
  for (let i = 0; i < 4; i++) {
    const r = d.res();
    void d.demo.api(ask(), r, "/api/automation/events");
    ev.push(r.status);
    open.push(r);
  }
  for (const r of open) for (const fn of r.closers) fn();
  assert.deepEqual(ev, [200, 200, 200, 200]);
  assert.equal(config.demoLimits.sockets, 3, "one page's socket, and the page before's while it closes");
});

test("parseDemoTracked: label:chain|chain:address, bad items skipped", () => {
  assert.deepEqual(parseDemoTracked("a:sol:X, :base:Y,broken,Two words:eth|base:0x1").map((t) => [t.label, t.chains, t.address]),
    [["a", ["sol"], "X"], [null, ["base"], "Y"], ["Two words", ["eth", "base"], "0x1"]]);
});

test("a quote kept open is one of the visitor's streams", async () => {
  const ip = "203.0.113.9";
  const ask = () => call("/demo/api/swap/quote/stream?inputMint=a&outputMint=b&amount=1", { ip });
  const open = [await ask(), await ask()];
  assert.deepEqual(open.map((r) => r.headers.get("content-type")), ["text/event-stream", "text/event-stream"]);
  assert.equal((await ask()).status, 429);
  await open[0].body.cancel();
  // The place is free again once the server sees the page leave.
  let r;
  for (let i = 0; i < 40 && r?.status !== 200; i++) {
    await new Promise((done) => setTimeout(done, 25));
    r = await ask();
  }
  assert.equal(r.status, 200);
  await Promise.all([open[1], r].map((x) => x.body.cancel()));
});
