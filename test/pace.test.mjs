import assert from "node:assert/strict";
import { test } from "node:test";
import { askRouter } from "../server/common.mjs";
import { paced } from "../server/pace.mjs";

/** An API at one request a second, two at once after a quiet spell. */
function freeKey() {
  let tokens = 2;
  let at = Date.now();
  const served = [];
  const ask = (name) => async () => {
    const now = Date.now();
    tokens = Math.min(2, tokens + (now - at) / 1000);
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
