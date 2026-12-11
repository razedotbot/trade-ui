/**
 * Explorer links per chain.
 * Run: `npm test` (or `node --test src/lib/chains.test.ts`) from trade-ui/.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAIN_IDS, CHAINS, explorerAccountUrl, explorerTxUrl, explorerUrl, nativePriceKey, nativeSymbol } from "./chains.ts";

const ADDRESS = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73"; // WETH on Robinhood Chain
const TX = "0x60f2d8e8ca8d64da9d3ded83a759a123ea28aca9f51a8f9b62cf34835b770cf9";

test("Robinhood Chain links open its Blockscout explorer", () => {
  assert.equal(explorerAccountUrl(ADDRESS, "robinhood"), `https://robinhoodchain.blockscout.com/address/${ADDRESS}`);
  assert.equal(explorerTxUrl(TX, "robinhood"), `https://robinhoodchain.blockscout.com/tx/${TX}`);
  assert.equal(explorerUrl("token", ADDRESS, "robinhood"), `https://robinhoodchain.blockscout.com/token/${ADDRESS}`);
});

test("every chain the API serves is known, with its coin as /chains and /prices name it", () => {
  assert.deepEqual([...CHAIN_IDS], ["sol", "eth", "bsc", "base", "robinhood", "arc", "xlayer", "monad", "elysium"]);
  const coins = Object.fromEntries(CHAIN_IDS.map((id) => [id, [nativeSymbol(id), nativePriceKey(id), CHAINS[id].networkId]]));
  assert.deepEqual(coins, {
    sol: ["SOL", "sol", 101],
    eth: ["ETH", "eth", 1],
    bsc: ["BNB", "bnb", 56],
    base: ["ETH", "eth", 8453],
    robinhood: ["ETH", "eth", 4663],
    arc: ["USDC", "usdc", 5042],
    xlayer: ["OKB", "okb", 196],
    monad: ["MON", "mon", 143],
    elysium: ["HYPE", "hype", 99901],
  });
});

test("explorer links of the newer chains", () => {
  assert.equal(explorerAccountUrl(ADDRESS, "arc"), `https://explorer.arc.io/address/${ADDRESS}`);
  assert.equal(explorerTxUrl(TX, "xlayer"), `https://www.oklink.com/x-layer/tx/${TX}`);
  assert.equal(explorerUrl("token", ADDRESS, "monad"), `https://monadscan.com/token/${ADDRESS}`);
  assert.equal(explorerTxUrl(TX, "elysium"), `https://elysium.kinetiq.xyz/explorer/tx/${TX}`);
});
