/** Run: node --test src/lib/recentTokens.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { recentToken, rememberToken } from "./recentTokens.ts";

const token = (chain: string, mint_address: string, symbol = "TKN") =>
  rememberToken({ chain, mint_address, symbol, name: "Token", dex: "", created_at: "" });

test("a token opened from a list starts from its row, on the row's own chain", () => {
  token("base", "0xabc");
  assert.equal(recentToken("base", "0xabc")?.symbol, "TKN");
  assert.equal(recentToken("bsc", "0xabc"), null);
  token("base", "0xabc", "NEW");
  assert.equal(recentToken("base", "0xabc")?.symbol, "NEW");
});

test("the oldest rows go first", () => {
  token("sol", "kept");
  for (let i = 0; i < 1_999; i++) token("sol", `t${i}`);
  assert.ok(recentToken("sol", "kept"));
  token("sol", "kept");
  token("sol", "one more");
  assert.ok(recentToken("sol", "kept"));
  assert.equal(recentToken("sol", "t0"), null);
});
