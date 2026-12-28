/**
 * EVM launches on the other launchpads (server/launchEvm.mjs): the request
 * each one gets, and the checks every router-built transaction passes before
 * a vault key signs it. Fixtures are real answers of router.raze.bot/launch
 * (11-12-2026, LIFT on Robinhood Chain 25-12-2026, o1 28-12-2026) for a test address: nothing
 * was signed or sent.
 * Run: `npm test` (or `node --test test/launchEvm.test.mjs`).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  checkedEvmLaunchTxs,
  evmLaunchBody,
  flapMetadata,
  launchFeeWei,
  needsPrivateSend,
  nextRound,
  toWei,
} from "../server/launchEvm.mjs";

const fx = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/launch-${n}.json`, import.meta.url), "utf8"));
const D = "0x9146F7f4A895900D73cE6f071C92318c5433A691";
const B = "0x1111111111111111111111111111111111111111";
const TOKEN = { name: "Raze Test", symbol: "RZT", description: "build check", image: "https://example.com/logo.png" };

describe("evmLaunchBody", () => {
  test("Flap: the deployer's dev buy and a tax token, nothing for other wallets", () => {
    const { body, plan } = evmLaunchBody({ chain: "monad", platform: "flap", amounts: [1, 0], flap: { buyTaxPct: 1, sellTaxPct: 2 } }, [D, B], TOKEN);
    assert.deepEqual(body.wallets, [D]);
    assert.deepEqual(body.amounts, [1]);
    assert.deepEqual(body.flap, { tokenKind: "tax", buyTaxBps: 100, sellTaxBps: 200, taxDurationSecs: 365 * 86_400, antiFarmerDurationSecs: 0 });
    assert.equal(plan.budgets[0], toWei(1));
    assert.throws(() => evmLaunchBody({ chain: "monad", platform: "flap", amounts: [1, 0.5], flap: { buyTaxPct: 1 } }, [D, B], TOKEN), /only the deployer buys/);
    assert.throws(() => evmLaunchBody({ chain: "monad", platform: "flap", amounts: [1], flap: {} }, [D], TOKEN), /buy or a sell tax/);
  });

  test("Clanker: every wallet's buy inside the deploy, paid by the deployer", () => {
    const { body, plan } = evmLaunchBody({ chain: "base", platform: "clanker", amounts: [0.01, 0.02] }, [D, B], TOKEN);
    assert.deepEqual(body.wallets, [D]);
    assert.deepEqual(body.devBuys, [{ recipient: D, amount: 0.01 }, { recipient: B, amount: 0.02 }]);
    assert.equal(plan.budgets[0], toWei("0.03"));
    assert.equal(plan.budgets[1], 0n);
  });

  test("Uniswap: liquidity counts in the deployer's budget, co-buys after the launch", () => {
    const { body, plan } = evmLaunchBody({ chain: "robinhood", platform: "uniswapv4", amounts: [0.01, 0.02], liquidity: 0.5 }, [D, B], { name: "A", symbol: "A" });
    assert.equal(body.coBuysAfterLaunch, true);
    assert.equal(body.uniswap.tokenRecipient, D);
    assert.equal(body.uniswap.lp, "burn");
    assert.equal(plan.budgets[0], toWei("0.51"));
    assert.equal(plan.budgets[1], toWei("0.02"));
    assert.equal(plan.coBuyers, true);
    assert.throws(() => evmLaunchBody({ chain: "robinhood", platform: "uniswapv4", amounts: [0] }, [D], { name: "A", symbol: "A" }), /liquidity/);
  });

  test("Doppler and LIFT: the router pins the metadata from the token, or takes a given URL; Four.meme and IGNIX say why they are not offered", () => {
    assert.throws(() => evmLaunchBody({ chain: "base", platform: "doppler", amounts: [0.01] }, [D], { name: "A", symbol: "A" }), /image URL/);
    const pinned = evmLaunchBody({ chain: "base", platform: "doppler", amounts: [0.01] }, [D], { name: "A", symbol: "A", image: "https://example.com/a.png", description: "d", twitter: "https://x.com/a" }).body;
    assert.deepEqual(pinned.token, { name: "A", symbol: "A", description: "d", image: "https://example.com/a.png", twitter: "https://x.com/a" });
    assert.equal("metadataUri" in pinned, false);
    const { body } = evmLaunchBody({ chain: "arc", platform: "lift", amounts: [5] }, [D], { name: "A", symbol: "A", metadataUri: "https://example.com/m.json" });
    assert.equal(body.quote, "usdc");
    assert.equal(body.metadataUri, "https://example.com/m.json");
    // Robinhood's LIFT refuses USDC, and has no co-buys outside an EIP-7702 batch.
    const hood = evmLaunchBody({ chain: "robinhood", platform: "lift", amounts: [0.001] }, [D], TOKEN);
    assert.equal(hood.body.quote, "weth");
    assert.equal(hood.plan.budgets[0], toWei("0.001"));
    assert.throws(() => evmLaunchBody({ chain: "robinhood", platform: "lift", amounts: [0.001, 0.001] }, [D, B], TOKEN), /only the deployer buys/);
    assert.throws(() => evmLaunchBody({ chain: "bsc", platform: "fourmeme", amounts: [0] }, [D], TOKEN), /Four\.meme's own API/);
    assert.throws(() => evmLaunchBody({ chain: "xlayer", platform: "ignix", amounts: [0] }, [D], TOKEN), /IGNIX/);
  });

  test("the launchpads with settings of their own: the router's block, one wallet, the default where the form says nothing", () => {
    const of = (chain, platform, more = {}) => evmLaunchBody({ chain, platform, amounts: [0.001], slippageBps: 1000, ...more }, [D], TOKEN).body;
    const c5 = of("bsc", "clanker5", { options: { sellTax: "2.5", other: "x" } });
    assert.deepEqual(c5.clanker5, { buyTax: 1, sellTax: 2.5, devBuy: { amount: "0.001", slippage: 10 } });
    assert.equal("slippageBps" in c5 || "amounts" in c5, false);
    assert.deepEqual(of("eth", "stockereum", { options: { fee: "3", holderRewards: true } }).stockereum, { feePct: 3, holderRewards: true });
    const quadra = of("base", "quadra");
    assert.deepEqual(quadra.quadra, { feePct: 1 });
    assert.equal("slippageBps" in quadra, false);
    assert.deepEqual(of("elysium", "evermor", { options: { fee: "2.5", rules: "fair" } }).evermor, { creatorFeeBps: 250, rules: "fair" });
    // Ascend writes the name and the ticker only, and refuses the rest.
    assert.deepEqual(of("elysium", "ascend").token, { name: "Raze Test", symbol: "RZT" });
    assert.throws(() => of("bsc", "clanker5", { options: { buyTax: "11" } }), /buy tax: 1 to 10/);
    assert.throws(() => of("bsc", "clanker5", { options: { buyTax: "" } }), /buy tax/);
    assert.throws(() => of("base", "quadra", { options: { fee: "2" } }), /unknown trading fee/);
    assert.throws(() => evmLaunchBody({ chain: "bsc", platform: "o1", amounts: [0, 1] }, [D, B], TOKEN), /only the deployer buys/);
  });

  test("Bags, nad.fun and Montra take a metadata URL of yours; Montra's other wallets buy after the launch", () => {
    for (const [chain, platform] of [["robinhood", "bags"], ["monad", "nadfun"], ["elysium", "montra"]]) {
      assert.throws(() => evmLaunchBody({ chain, platform, amounts: [0] }, [D], TOKEN), /metadata JSON/);
    }
    const { body, plan } = evmLaunchBody({ chain: "elysium", platform: "montra", amounts: [1, 2], options: { fee: "5" } }, [D, B], { ...TOKEN, metadataUri: "ipfs://x" });
    assert.deepEqual(body.montra, { feeTierPips: 50_000, feeRoute: "creator" });
    assert.equal(body.coBuys, "after");
    assert.equal(plan.coBuyers, true);
    assert.deepEqual(plan.budgets, [toWei(1), toWei(2)]);
  });

  test("toWei is exact", () => {
    assert.equal(toWei("0.1"), 100000000000000000n);
    assert.equal(toWei(0.3), 300000000000000000n);
  });
});

describe("checkedEvmLaunchTxs on real router answers", () => {
  test("Clanker on Base: one deploy to the factory, paying the dev buys", () => {
    const { answer, catalog } = fx("clanker-base");
    const txs = checkedEvmLaunchTxs(answer, { chain: "base", platform: "clanker", wallets: [D], budgets: [toWei("0.001")], catalog });
    assert.equal(txs.length, 1);
    assert.equal(txs[0].to, answer.factory.toLowerCase());
    assert.equal(txs[0].value, toWei("0.001"));
    assert.throws(() => checkedEvmLaunchTxs(answer, { chain: "base", platform: "clanker", wallets: [D], budgets: [toWei("0.0001")], catalog }), /more than that wallet/);
  });

  test("Genius on BSC: the dev buy plus the launch fee the router read", () => {
    const { answer, catalog } = fx("genius-bsc");
    assert.ok(launchFeeWei(answer, "genius") > 0n);
    const txs = checkedEvmLaunchTxs(answer, { chain: "bsc", platform: "genius", wallets: [D], budgets: [toWei("0.001")], catalog });
    assert.equal(txs[0].stage, "launchAndBuy");
    assert.throws(() => checkedEvmLaunchTxs(answer, { chain: "base", platform: "genius", wallets: [D], budgets: [toWei("0.001")], catalog }), /another chain/);
  });

  test("o1 on Robinhood: the launch fee, which the router writes in decimal, next to the dev buy", () => {
    const { answer, catalog } = fx("o1-robinhood");
    assert.equal(launchFeeWei(answer, "o1"), toWei("0.001"));
    const ctx = { chain: "robinhood", platform: "o1", wallets: [D], budgets: [toWei("0.001")], catalog };
    assert.equal(checkedEvmLaunchTxs(answer, ctx)[0].value, toWei("0.002"));
    assert.throws(() => checkedEvmLaunchTxs(answer, { ...ctx, budgets: [0n] }), /more than that wallet/);
  });

  test("LIFT on Arc: the USDC approve to the factory first, then another build", () => {
    const { answer, catalog } = fx("lift-arc");
    const txs = checkedEvmLaunchTxs(answer, { chain: "arc", platform: "lift", wallets: [D], budgets: [0n], catalog });
    assert.equal(txs[0].stage, "approve");
    assert.equal(nextRound(answer, "lift"), "launch");
  });

  test("LIFT on Robinhood: the ETH of the dev buy wrapped and approved, then another build", () => {
    const { answer, catalog } = fx("lift-robinhood");
    const txs = checkedEvmLaunchTxs(answer, { chain: "robinhood", platform: "lift", wallets: [B], budgets: [toWei("0.001")], catalog });
    assert.deepEqual(txs.map((t) => t.stage), ["wrap", "approve"]);
    assert.equal(nextRound(answer, "lift"), "launch");
  });

  test("refused: another wallet, an unknown contract, an approve to an unknown spender, type 4", () => {
    const { answer, catalog } = fx("genius-bsc");
    const ctx = { chain: "bsc", platform: "genius", wallets: [D], budgets: [toWei("0.001")], catalog };
    const tx = answer.unsignedTxs[0];
    const with1 = (patch) => ({ ...answer, unsignedTxs: [{ ...tx, ...patch }] });
    assert.throws(() => checkedEvmLaunchTxs(with1({ from: B }), ctx), /outside this launch/);
    assert.throws(() => checkedEvmLaunchTxs(with1({ to: B }), ctx), /did not name/);
    assert.throws(() => checkedEvmLaunchTxs(with1({ to: D }), ctx), /did not name/);
    assert.throws(() => checkedEvmLaunchTxs(with1({ type: 4 }), ctx), /EIP-1559/);
    assert.throws(() => checkedEvmLaunchTxs(with1({ gas: "0x2faf0800" }), ctx), /gas/);
    const approve = `0x095ea7b3${"0".repeat(24)}${B.slice(2).toLowerCase()}${"f".repeat(64)}`;
    assert.throws(() => checkedEvmLaunchTxs(with1({ data: approve, to: answer.router, value: "0x0" }), ctx), /unknown spender/);
  });

  test("a private send is refused before signing", () => {
    assert.equal(needsPrivateSend({ uniswap: { send: "raze-rpc POST /eth/private (Flashbots and the other builders)" } }, "uniswapv2"), true);
    assert.equal(needsPrivateSend({ uniswap: { send: null } }, "uniswapv2"), false);
  });
});

describe("flapMetadata", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const fake = (answer) => async (url, init) => {
    if (!init?.method) return new Response(PNG, { status: 200 });
    const form = init.body;
    const ops = JSON.parse(form.get("operations"));
    assert.equal(ops.variables.meta.creator, "0x0000000000000000000000000000000000000000");
    assert.equal(ops.variables.meta.description, "build check");
    assert.ok(form.get("0") instanceof Blob);
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  };

  test("pins through Flap's upload and returns the CID", async () => {
    const cid = await flapMetadata(TOKEN, { fetch: fake({ data: { create: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" } }) });
    assert.equal(cid, "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku");
  });

  test("no CID: refused, nothing sent", async () => {
    await assert.rejects(flapMetadata(TOKEN, { fetch: fake({ errors: [{ message: "nope" }] }) }), /gave no CID.*nope/);
  });
});
