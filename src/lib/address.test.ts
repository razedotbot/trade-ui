/** Run: node --test src/lib/address.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressKey, isEvmAddress, isSolAddress } from "./address.ts";
import { CHAIN_IDS } from "./chains.ts";
import { quoteMints } from "./quoteMints.ts";

const CHECKSUMMED = "0x52908400098527886E0F7030069857D2E4169EE7";
const SOL = "So11111111111111111111111111111111111111112";

test("an EVM address is one wallet in any case, a Solana one is not", () => {
  assert.equal(addressKey(CHECKSUMMED), addressKey(CHECKSUMMED.toLowerCase()));
  assert.equal(addressKey(SOL), SOL);
  assert.notEqual(addressKey(SOL), addressKey(SOL.toLowerCase()));
});

test("each family's shape", () => {
  assert.deepEqual([CHECKSUMMED, SOL, "0x1234", ""].map(isEvmAddress), [true, false, false, false]);
  assert.deepEqual([CHECKSUMMED, SOL, "0x1234", ""].map(isSolAddress), [false, true, false, false]);
});

test("a quote's balance is found: its address is spelled as the API spells tokens", () => {
  for (const chain of CHAIN_IDS) for (const q of quoteMints(chain)) {
    if (q.mint) assert.equal(q.mint, addressKey(q.mint), `${q.label} on ${chain}`);
  }
});
