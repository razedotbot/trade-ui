/**
 * The waits between two openings of the live WebSocket.
 * Run: `npm test` (or `node --test src/api/reconnect.test.ts`) from trade-ui/.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReconnectWaits } from "./reconnect.ts";

const LADDER = [1_500, 3_000, 6_000, 12_000, 24_000, 30_000, 30_000];

test("a socket that drops as soon as it opens is tried later and later", () => {
  const waits = new ReconnectWaits(() => 0);
  assert.deepEqual(LADDER.map(() => {
    waits.closedAfter(50);
    return waits.next();
  }), LADDER);
});

test("a socket that held starts over from the first wait", () => {
  const waits = new ReconnectWaits(() => 0);
  for (let i = 0; i < 6; i++) waits.next();
  waits.closedAfter(29_999);
  assert.equal(waits.next(), 30_000);
  waits.closedAfter(30_000);
  assert.equal(waits.next(), 1_500);
});

test("in the long run a dropping socket opens at most twice a minute, whatever it lives", () => {
  for (const lives of [0, 1_000, 10_000, 29_999, 30_000, 59_000]) {
    const waits = new ReconnectWaits(() => 0);
    for (let i = 0; i < 6; i++) waits.next();
    let t = 0;
    let opened = 0;
    while (t < 3_600_000) {
      opened += 1;
      t += lives;
      waits.closedAfter(lives);
      t += waits.next();
    }
    assert.ok(opened <= 121, `${lives} ms: ${opened} openings in an hour`);
  }
});

test("tabs that dropped together do not wait the same time", () => {
  assert.equal(new ReconnectWaits(() => 0).next(), 1_500);
  assert.equal(new ReconnectWaits(() => 1).next(), 1_875);
});

test("a change of API settings starts over", () => {
  const waits = new ReconnectWaits(() => 0);
  for (let i = 0; i < 6; i++) waits.next();
  waits.reset();
  assert.equal(waits.next(), 1_500);
});
