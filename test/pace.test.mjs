import assert from "node:assert/strict";
import { test } from "node:test";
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
  const quote = paced(api.ask("quote"), { first: true });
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
