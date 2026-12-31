import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createApi } from "../server/api.mjs";
import { askRouter } from "../server/common.mjs";
import { createEvm } from "../server/evm.mjs";
import { paced } from "../server/pace.mjs";
import { describeLaunchError } from "../server/launch.mjs";
import { createQuotes } from "../server/quotes.mjs";

/** An API at `rate` requests a second (one, on Free), two seconds' worth at
 *  once after a quiet spell. */
function freeKey(rate = 1) {
  let tokens = 2 * rate;
  let at = Date.now();
  const served = [];
  const ask = (name) => async () => {
    const now = Date.now();
    tokens = Math.min(2 * rate, tokens + ((now - at) * rate) / 1000);
    at = now;
    if (tokens < 1) return { status: 429 };
    tokens -= 1;
    served.push(name);
    return { status: 200, name };
  };
  return { ask, served };
}

test("over the rate, requests wait their turn: trades first, the rest in order", async () => {
  const api = freeKey();
  const reads = ["a", "b", "c", "d"].map((n) => paced(api.ask(n)));
  await new Promise((r) => setTimeout(r, 50));
  const quote = paced(api.ask("quote"), { rank: 2 });
  const all = await Promise.all([...reads, quote]);
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.deepEqual(api.served, ["a", "b", "quote", "c", "d"]);
});

test("whoever left is dropped, and an answer that is not a 429 comes back as it is", async () => {
  const api = freeKey();
  const gone = new AbortController();
  const reads = [paced(api.ask("a")), paced(api.ask("b")), paced(api.ask("left"), { signal: gone.signal }), paced(api.ask("c"))];
  gone.abort();
  const [, , left, c] = await Promise.allSettled(reads);
  assert.equal(left.status, "rejected");
  assert.equal(c.value.status, 200);
  assert.deepEqual(api.served, ["a", "b", "c"]);
  assert.equal((await paced(async () => ({ status: 503 }))).status, 503);
  await assert.rejects(paced(async () => { throw new Error("down"); }), /down/);
});

test("after a refusal the queue goes on at the plan's rate, and asks a small plan little more than before", { timeout: 60_000 }, async () => {
  const drain = async (rate, asks) => {
    const api = freeKey(rate);
    let tries = 0;
    const from = Date.now();
    await Promise.all(Array.from({ length: asks }, (_, i) => paced(async () => {
      tries += 1;
      await new Promise((r) => setTimeout(r, 40));
      return api.ask(i)();
    })));
    assert.equal(api.served.length, asks);
    return { s: (Date.now() - from) / 1000, tries };
  };
  // 60 at once, the other 60 at 30 a second: 2 s at best.
  const pro = await drain(30, 120);
  assert.ok(pro.s < 3.5, `${pro.s} s`);
  // 2 at once, the other 5 at one a second.
  const free = await drain(1, 7);
  assert.ok(free.s < 6 && free.tries < 45, JSON.stringify(free));
});

/** Raze's door: a key at one request a second, then launch, whose own limit
 *  ("at most 10 launches a minute") is reached. */
function door() {
  const api = freeKey();
  const paid = [];
  const fetch = async (url) => {
    const name = new URL(url).pathname;
    const { status } = await api.ask(name)();
    if (status === 429) return Response.json({ error: { code: "rate_limited", message: "too many requests" } }, { status });
    paid.push(name);
    if (name !== "/launch/sol") return Response.json({ name });
    return Response.json({ ok: false, error: { code: "rate_limited", message: "at most 10 launches a minute from one client" } }, { status: 429 });
  };
  return { paid, ask: (path, opts) => askRouter(`http://raze.test${path}`, { body: {}, fetch, ...opts }) };
}

test("a launch over launch's own limit is asked, and paid, once, and holds nobody", { timeout: 20_000 }, async () => {
  const raze = door();
  const launch = await raze.ask("/launch/sol", { rank: 1 });
  assert.equal(launch.status, 429);
  assert.equal(launch.j.ok, false);
  const from = Date.now();
  assert.equal((await raze.ask("/swap-instructions")).status, 200);
  assert.ok(Date.now() - from < 200);
  assert.deepEqual(raze.paid, ["/launch/sol", "/swap-instructions"]);
});

test("a sale goes ahead of a launch that waits for the key", { timeout: 20_000 }, async () => {
  const raze = door();
  await Promise.all([raze.ask("/a"), raze.ask("/b")]);
  const launches = [raze.ask("/launch/sol", { rank: 1 }), raze.ask("/launch/sol", { rank: 1 })];
  await new Promise((r) => setTimeout(r, 100));
  await raze.ask("/swap-instructions");
  await Promise.all(launches);
  assert.deepEqual(raze.paid, ["/a", "/b", "/swap-instructions", "/launch/sol", "/launch/sol"]);
});

const SOLANA = "/api/swap/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=";
const EVM = "/api/evm/quote?chain=base&inputMint=native&outputMint=0x833589fcd6edb6e08f4c7c32d4f71b54bda02913&amount=";
for (const [chain, path] of [["Solana", SOLANA], ["EVM", EVM]]) {
  test(`${chain}: an amount typed over leaves the queue unpaid`, { timeout: 30_000 }, async (t) => {
    const api = freeKey();
    const fetchRouter = async (url) => {
      const { status } = await api.ask(new URL(url).searchParams.get("amount"))();
      return status === 429
        ? Response.json({ error: { code: "rate_limited", message: "too many requests" } }, { status })
        : Response.json({ outAmount: "1" });
    };
    const config = { routerBase: "http://raze.test", routerEvmBase: "http://raze.test/evm", apiKey: "k", maxSlippageBps: 5000, evmRpc: {} };
    const handle = createApi({
      auth: { sessionOf: () => "session" }, config,
      quotes: createQuotes(config, { fetch: fetchRouter }), evm: createEvm(config, { fetch: fetchRouter }),
    });
    const server = http.createServer((req, res) => void handle(req, res, new URL(req.url, "http://local").pathname));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => server.close());
    // The panel's way: each new amount cancels the question before it.
    let typed = new AbortController();
    let last;
    for (let i = 1; i <= 10; i++) {
      typed.abort();
      typed = new AbortController();
      last = fetch(`http://127.0.0.1:${server.address().port}${path}${i}000`, { signal: typed.signal });
      last.catch(() => {});
      await new Promise((r) => setTimeout(r, 50));
    }
    await (await last).text();
    assert.deepEqual(api.served, ["1000", "2000", "10000"]);
  });
}

test("only launch's own limit says 10 launches a minute", () => {
  const own = { ok: false, error: { code: "rate_limited", message: "at most 10 launches a minute from one client" } };
  assert.match(describeLaunchError(429, own), /at most 10 a minute/);
  for (const other of [{ error: { code: "rate_limited", message: "too many requests" } }, null]) {
    assert.equal(describeLaunchError(429, other), "Too many requests for this API key: wait a moment");
  }
});
