/**
 * Orders end to end on a local Solana fork: the live market feed fires them,
 * the live Raze router quotes and builds them, the order engine signs with a
 * throwaway vault key, and the transaction goes to surfpool on 127.0.0.1,
 * which runs it on accounts forked from mainnet. Nothing reaches a live
 * network but the API's feed and the router's quote and build.
 *
 *   surfpool start --rpc-url https://api.mainnet-beta.solana.com --port 18899 \
 *     --ws-port 18900 --no-tui --no-deploy --skip-blockhash-check
 *   FORK_SOLANA_RPC=http://127.0.0.1:18899 node test/fork/solana.mjs
 *
 * A limit buy set above the token's live price fires on the feed's first
 * frame; then a take-profit of 100% set below it sells everything back.
 */
import assert from "node:assert/strict";
import { createSolana } from "../../server/solana.mjs";
import { createQuotes } from "../../server/quotes.mjs";
import { apiConfig, engineFor, mustBeLocal, show, throwawayVault, until } from "./common.mjs";

const RPC = process.env.FORK_SOLANA_RPC || "http://127.0.0.1:18899";
const TOKEN = process.env.FORK_SOLANA_TOKEN || "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // Bonk
mustBeLocal(RPC, "FORK_SOLANA_RPC");

const config = { ...apiConfig(), rpcUrl: RPC, allowSplit: false, maxSlippageBps: 5000, priorityMaxLamports: 100_000 };
const solana = createSolana(config);
const quotes = createQuotes(config);
const { vault, cleanup } = await throwawayVault();
const [wallet] = await vault.generate("sol", { label: "fork" });
await solana.rpc("requestAirdrop", [wallet.address, 2_000_000_000]);
for (let i = 0; i < 40 && (await solana.balance(wallet.address)) === 0n; i++) await new Promise((r) => setTimeout(r, 250));
console.log(`wallet ${wallet.address}: ${(await solana.balance(wallet.address)).toString()} lamports on the fork`);

const { feed, engine } = engineFor({ vault, solana, quotes, evm: null, config });
await engine.resume();
const price = async () => {
  const r = await fetch(`${config.apiBase}/v1/tokens/sol/${TOKEN}`, { headers: { "x-api-key": config.apiKey } });
  const j = await r.json();
  return Number(j.priceUsd ?? j.data?.priceUsd);
};
const p = await price();
console.log(`live price ${p} USD`);

const [buy] = await engine.create({
  chain: "sol", token: TOKEN, walletIds: [wallet.id], slippageBps: 500, priorityFeeLamports: 10_000,
  legs: [{ kind: "limit_buy", metric: "price", value: p * 1.5, amountRaw: "50000000" }],
});
const b = await until(engine, buy.id);
console.log(`buy: ${show(b)}`);
assert.equal(b.status, "filled");
const held = await solana.tokenBalance(wallet.address, TOKEN);
console.log(`holds ${held} raw of the token`);
assert.ok(held > 0n);

const [tp] = await engine.create({
  chain: "sol", token: TOKEN, walletIds: [wallet.id], slippageBps: 500, priorityFeeLamports: 10_000,
  legs: [{ kind: "take_profit", metric: "price", value: p * 0.5, share: 100 }],
});
const s = await until(engine, tp.id);
console.log(`take-profit: ${show(s)}`);
assert.equal(s.status, "filled");
assert.equal(s.tx.inAmount, held.toString(), "100% sells the whole balance");
assert.equal(await solana.tokenBalance(wallet.address, TOKEN), 0n);
console.log("ok: both orders fired once each, signed by the vault, landed on the fork");
engine.lock();
feed.close();
await cleanup();
process.exit(0);
