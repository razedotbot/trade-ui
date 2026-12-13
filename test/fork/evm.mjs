/**
 * Orders end to end on a local EVM fork (Base on anvil): the live market
 * feed fires them, the live Raze EVM router quotes and builds them, the
 * order engine checks and signs with a throwaway vault key and sends to
 * anvil on 127.0.0.1. Nothing reaches a live network but the API's feed and
 * the router's quote and build.
 *
 *   anvil --fork-url https://mainnet.base.org --port 18545
 *   FORK_EVM_RPC=http://127.0.0.1:18545 node test/fork/evm.mjs
 *
 * The router simulates each build on mainnet, where the throwaway wallet
 * has nothing, so it answers `simulation: failed (insufficient_balance)` and
 * no gas limits. A local relay passes the router's quote and build through
 * unchanged except for those two fields: the simulation marked passed and
 * each gas limit estimated on the fork (1.5M where the estimate needs an
 * approval mined first). The calldata, router, amounts and floor are the
 * live router's own, and server/evm.mjs checks them as for any swap.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { createEvm } from "../../server/evm.mjs";
import { apiConfig, engineFor, mustBeLocal, show, throwawayVault, until } from "./common.mjs";

const RPC = process.env.FORK_EVM_RPC || "http://127.0.0.1:18545";
const CHAIN = "base";
const TOKEN = process.env.FORK_EVM_TOKEN || "0x4ed4e862860bed51a9570b96d89af5e1b0efefed"; // DEGEN
mustBeLocal(RPC, "FORK_EVM_RPC");
const api = apiConfig();

async function forkRpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

// The relay: the live router, with the simulation and gas taken from the fork.
const relay = http.createServer(async (req, res) => {
  const url = `${api.routerEvmBase}${req.url}`;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks).toString() : undefined;
  const r = await fetch(url, { method: req.method, headers: { "content-type": "application/json", "x-api-key": api.apiKey }, body });
  let j = await r.json();
  if (req.url.startsWith("/swap") && r.status === 200) {
    for (const tx of [...(j.setupTransactions ?? []), j.swapTransaction]) {
      if (tx.gas) continue;
      try {
        tx.gas = BigInt(await forkRpc("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data, value: `0x${BigInt(tx.value).toString(16)}` }]) * 2n).toString();
      } catch {
        tx.gas = "1500000";
      }
    }
    console.log(`  relay: router simulation said ${j.simulation?.status}/${j.simulation?.reason}; marked passed for the fork`);
    j = { ...j, simulation: { ...j.simulation, status: "passed" } };
  }
  res.writeHead(r.status, { "content-type": "application/json" });
  res.end(JSON.stringify(j));
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const relayBase = `http://127.0.0.1:${relay.address().port}`;

const evmRpc = { [CHAIN]: { http: RPC, ws: RPC.replace(/^http/, "ws") } };
const config = { ...api, routerEvmBase: relayBase, evmRpc, maxSlippageBps: 5000 };
const evm = createEvm(config);
const { vault, cleanup } = await throwawayVault();
const [wallet] = await vault.generate("evm", { label: "fork" });
await forkRpc("anvil_setBalance", [wallet.address, "0xDE0B6B3A7640000"]); // 1 ETH, on the fork only
console.log(`wallet ${wallet.address}: ${(await evm.balance(CHAIN, wallet.address, "native")).raw} wei on the fork`);

const { feed, engine } = engineFor({ vault, solana: null, quotes: null, evm, config });
await engine.resume();
const r = await fetch(`${api.apiBase}/v1/tokens/${CHAIN}/${TOKEN}`, { headers: { "x-api-key": api.apiKey } });
const tj = await r.json();
const p = Number(tj.priceUsd ?? tj.data?.priceUsd);
console.log(`live price ${p} USD`);

const [buy] = await engine.create({
  chain: CHAIN, token: TOKEN, walletIds: [wallet.id], slippageBps: 300,
  legs: [{ kind: "limit_buy", metric: "price", value: p * 1.5, amountRaw: "2000000000000000" }],
});
const b = await until(engine, buy.id);
console.log(`buy: ${show(b)}`);
assert.equal(b.status, "filled");
const held = BigInt((await evm.balance(CHAIN, wallet.address, TOKEN)).raw);
console.log(`holds ${held} raw of the token`);
assert.ok(held > 0n);
const receipt = await forkRpc("eth_getTransactionReceipt", [b.fill.id]);
assert.equal(receipt.status, "0x1");

const [sl] = await engine.create({
  chain: CHAIN, token: TOKEN, walletIds: [wallet.id], slippageBps: 300,
  legs: [{ kind: "stop_loss", metric: "price", value: p * 2, share: 100 }],
});
const s = await until(engine, sl.id);
console.log(`stop-loss: ${show(s)} approvals ${s.fill?.approvals?.length ?? 0}`);
assert.equal(s.status, "filled");
assert.equal(s.tx.inAmount, held.toString(), "100% sells the whole balance");
assert.equal(BigInt((await evm.balance(CHAIN, wallet.address, TOKEN)).raw), 0n);
console.log("ok: both orders fired once each, signed by the vault, landed on the fork");
engine.lock();
feed.close();
relay.close();
await cleanup();
process.exit(0);
