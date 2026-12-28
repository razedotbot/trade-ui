/**
 * The server side of a launch: the form narrowed to the router's body, the
 * vault signing only its own empty slots, the EVM checks, and a whole job
 * against a fake router and RPC.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519.js";
import { getTransactionDecoder } from "@solana/kit";
import { generateKey, solanaSign, toBase58 } from "../server/keys.mjs";
import {
  checkedEvmLaunch,
  createLaunch,
  describeLaunchError,
  launchBody,
  publicRpc,
  signLaunchTx,
} from "../server/launch.mjs";
import { FEE_PROVIDERS } from "../server/launchpads.mjs";
import { EvmError, evmAddressOfKey } from "../server/evm.mjs";

const TOKEN = { name: "Test", symbol: "$TST", description: "a test", image: "https://example.com/i.png" };
const pub = (k) => k.secret.subarray(32);

/**
 * A legacy transaction whose signers are `signers` (fee payer first), with
 * the slots of `presigned` already signed.
 */
function legacyTx(signers, presigned = []) {
  const program = new Uint8Array(32).fill(7);
  const message = Uint8Array.from([
    signers.length, 0, 1,
    signers.length + 1, ...signers.flatMap((k) => [...pub(k)]), ...program,
    ...new Uint8Array(32).fill(1),
    1, signers.length, 0, 0, 1, 9,
  ]);
  const sigs = signers.flatMap((k) => [...(presigned.includes(k) ? solanaSign(k.secret, message) : new Uint8Array(64))]);
  return { b64: Buffer.from(Uint8Array.from([signers.length, ...sigs, ...message])).toString("base64"), message };
}

function sigOf(b64, address) {
  return getTransactionDecoder().decode(Buffer.from(b64, "base64")).signatures[address];
}

describe("launchBody", () => {
  const addrs = ["A".repeat(44), "B".repeat(44)];

  test("Pump.fun: the token, amounts and options the UI offers, nothing else", () => {
    const b = launchBody({
      chain: "sol", platform: "pump", amounts: [0.5, "0.2"], token: TOKEN, slippageBps: 1000,
      mayhem: true, feeWallet: "x", feeBps: 100, jitoTipSol: 1, offchainCreator: "y",
    }, addrs);
    assert.deepEqual(b, {
      platform: "pump", wallets: addrs, amounts: [0.5, 0.2], encoding: "base64", slippageBps: 1000,
      quoteMint: "SOL", mayhem: true,
      token: { name: "Test", symbol: "TST", description: "a test", image: "https://example.com/i.png" },
    });
  });

  test("refuses what the router would refuse, before calling it", () => {
    assert.throws(() => launchBody({ chain: "sol", amounts: [1], token: { ...TOKEN, image: "" } }, addrs.slice(0, 1)), /image/);
    assert.throws(() => launchBody({ chain: "sol", amounts: [1], token: { ...TOKEN, image: "file:///etc/passwd" } }, addrs.slice(0, 1)), /http/);
    assert.throws(() => launchBody({ chain: "sol", platform: "bonk", amounts: [1], token: TOKEN }, addrs.slice(0, 1)), /Unknown launchpad/);
    assert.throws(() => launchBody({ chain: "sol", amounts: [1], token: TOKEN }, addrs), /One amount per wallet/);
    assert.throws(() => launchBody({ chain: "sol", amounts: [1], token: TOKEN, mintKey: toBase58(new Uint8Array(32).fill(3)) }, addrs.slice(0, 1)), /64-byte/);
    assert.throws(() => launchBody({ chain: "sol", platform: "meteora", amounts: [1, 0], token: TOKEN }, addrs), /must buy/);
    assert.throws(() => launchBody({ chain: "sol", amounts: [-1], token: TOKEN }, addrs.slice(0, 1)), /not an amount/);
  });

  test("Meteora DAMM v2: the pool opens at the market cap asked for; DBC: a config of yours", () => {
    const own = { ...TOKEN, image: "", metadataUri: "https://example.com/m.json" };
    const damm = (options, token = own) => launchBody({ chain: "sol", platform: "meteoradamm", amounts: [1], token, options }, addrs.slice(0, 1));
    const b = damm({ marketCap: "30", fee: "2" });
    // 30 SOL over 1e15 atoms, as the square root of a price in Q64.64.
    assert.ok(Math.abs((Number(b.pool.sqrtMinPrice) / 2 ** 64) ** 2 * 1e15 - 30e9) < 1);
    assert.equal(b.pool.baseFee.cliffFeeNumerator, 20_000_000);
    assert.deepEqual(b.lock, { kind: "permanent" });
    assert.equal("lock" in damm({ lock: "none" }), false);
    assert.throws(() => damm({ marketCap: "0" }), /market cap: 0.1 to/);
    assert.throws(() => damm({}, TOKEN), /metadata JSON/);
    const dbc = (config) => launchBody({ chain: "sol", platform: "meteoradbc", amounts: [1], token: own, options: { config } }, addrs.slice(0, 1));
    const config = generateKey("sol").address;
    assert.equal(dbc(config).configAddress, config);
    assert.throws(() => dbc(""), /DBC config/);
    assert.throws(() => dbc("0x12"), /Solana address/);
  });

  test("Bags: a share for every kind of account the page offers, and only the ones Bags takes", () => {
    const with1 = (provider) => launchBody({ chain: "sol", platform: "meteora", amounts: [1], token: TOKEN, feeClaimers: [{ provider, username: "someone", bps: 500 }] }, addrs.slice(0, 1));
    for (const provider of FEE_PROVIDERS) assert.deepEqual(with1(provider).feeClaimers, [{ provider, username: "someone", bps: 500 }]);
    for (const provider of ["instagram", "onlyfans"]) assert.throws(() => with1(provider), /unknown provider/);
  });

  test("pons: the deployer's dev buy and the pair", () => {
    const b = launchBody({ chain: "robinhood", amounts: [0.01, 0], token: TOKEN, creatorTaxBps: 100, slippageBps: 9999 }, ["0xa", "0xb"]);
    assert.equal(b.platform, "pons");
    assert.equal(b.devBuyEth, 0.01);
    assert.equal(b.pairToken, "eth");
    assert.equal(b.slippageBps, 9000);
    assert.equal(b.creatorTaxBps, 100);
  });
});

describe("signLaunchTx", () => {
  const creator = generateKey("sol");
  const buyer = generateKey("sol");
  const mint = generateKey("sol");
  const outsider = generateKey("sol");
  const keys = new Map([creator, buyer].map((k) => [k.address, k.secret]));

  test("fills the launch's empty slots and keeps the mint's", () => {
    const { b64, message } = legacyTx([creator, mint], [mint]);
    const s = signLaunchTx(b64, keys);
    assert.equal(s.payer, creator.address);
    assert.equal(s.version, "legacy");
    assert.ok(ed25519.verify(sigOf(s.signed, creator.address), message, pub(creator)));
    assert.ok(ed25519.verify(sigOf(s.signed, mint.address), message, pub(mint)));
    assert.equal(s.signature, toBase58(sigOf(s.signed, creator.address)));
  });

  test("refuses a transaction paid by, or needing, a wallet outside the launch", () => {
    assert.throws(() => signLaunchTx(legacyTx([outsider]).b64, keys), /outside this launch/);
    assert.throws(() => signLaunchTx(legacyTx([creator, outsider]).b64, keys), /not in this launch/);
    assert.throws(() => signLaunchTx("AAAA", keys), /unreadable/);
    assert.throws(() => signLaunchTx(null, keys), /unreadable/);
  });
});

describe("checkedEvmLaunch", () => {
  const deployer = "0x5f330f0d2ec6349a1634248ef0379ef346dde24f";
  const router = "0xe33e9e479df8802cb0866d5d05258bec4cf62948";
  const data = (over = {}) => ({
    router, factory: "0x1111111111111111111111111111111111111111", launchFee: "0x1c6bf52634000",
    unsignedTxs: [{
      stage: "launchAndBuy", chainId: 4663, type: 2, from: deployer, to: router, data: "0xabcdef",
      value: "0x2386f26fc10000", gas: "0x44aa20", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x1", ...over,
    }],
  });

  test("passes the deployer's launch with the dev buy and the fee", () => {
    const [tx] = checkedEvmLaunch(data(), { deployer, devBuy: 0.01 });
    assert.equal(tx.to, router);
    assert.equal(tx.value, 10n ** 16n);
  });

  test("refuses another sender, contract, chain or a larger value", () => {
    assert.throws(() => checkedEvmLaunch(data({ from: router }), { deployer, devBuy: 0.01 }), /another wallet/);
    assert.throws(() => checkedEvmLaunch(data({ to: deployer }), { deployer, devBuy: 0.01 }), /unexpected contract/);
    assert.throws(() => checkedEvmLaunch(data({ chainId: 1 }), { deployer, devBuy: 0.01 }), /another chain/);
    assert.throws(() => checkedEvmLaunch(data({ value: "0xde0b6b3a7640000" }), { deployer, devBuy: 0.01 }), /value/);
  });
});

test("publicRpc: the router cannot reach a private RPC", () => {
  assert.equal(publicRpc("https://api.mainnet-beta.solana.com"), true);
  for (const u of ["http://127.0.0.1:8899", "http://localhost:8899", "http://192.168.1.4", "http://10.0.0.2", "http://[::1]:8899", "http://node.lan"]) {
    assert.equal(publicRpc(u), false, u);
  }
});

test("a refused launch says why, in the router's words", () => {
  const said = (status, code, message) => describeLaunchError(status, { ok: false, error: { code, message } });
  assert.match(said(503, "upstream_timeout", "Launch request timed out"), /more than 90 s/);
  assert.equal(said(400, "bad_request", "a token needs a name"), "Launch refused: a token needs a name");
  assert.equal(said(500, "launch_failed", "Bags answered 500"), "Launch failed: Bags answered 500");
  assert.match(describeLaunchError(401, { error: { code: "unauthorized" } }), /RAZE_API_KEY/);
  assert.equal(describeLaunchError(500, null), "Launch failed (HTTP 500)");
});

describe("a launch job", () => {
  async function run({ mode = "safe", statuses = () => ({ confirmationStatus: "confirmed", err: null }) } = {}) {
    const creator = generateKey("sol");
    const buyer = generateKey("sol");
    const mint = generateKey("sol");
    const create = legacyTx([creator, mint], [mint]).b64;
    const buy = legacyTx([buyer]).b64;
    const calls = [];
    const fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      const legs = [{ kind: "create", version: 0, wallet: creator.address, walletIndex: 0 }, { kind: "buy", version: 0, wallet: buyer.address, walletIndex: 1 }];
      const data = { platform: "pump", family: "solana", mint: mint.address, encoding: "base64", transactions: [create, buy], legs };
      return new Response(JSON.stringify({ ok: true, data, error: null, nextCursor: null }));
    };
    const sent = [];
    const solana = {
      async rpc(method, params) {
        if (method === "sendTransaction") {
          sent.push(params);
          const tx = getTransactionDecoder().decode(Buffer.from(params[0], "base64"));
          return toBase58(Object.values(tx.signatures)[0]);
        }
        if (method === "getSignatureStatuses") return { value: params[0].map(statuses) };
        throw new Error(method);
      },
    };
    const launch = createLaunch(
      { launchBase: "https://router.test/launch", apiKey: "k", launchRpcUrl: "https://rpc.test", evmRpc: {} },
      { solana, evm: {}, fetch, pollMs: 1 },
    );
    const wallets = [creator, buyer].map((k, i) => ({ id: `w_${i}`, family: "sol", address: k.address, secret: Uint8Array.from(k.secret) }));
    const { id } = launch.start({ chain: "sol", platform: "pump", amounts: [0.1, 0.2], token: TOKEN, sendMode: mode }, wallets);
    let job;
    for (let i = 0; i < 200 && !(job = launch.job(id)).done; i++) await new Promise((r) => setTimeout(r, 5));
    return { job, calls, sent, wallets, mint };
  }

  test("builds with the vault's addresses and the RPC, signs, sends the create first, confirms", async () => {
    const { job, calls, sent, wallets, mint } = await run();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://router.test/launch/sol");
    assert.deepEqual(calls[0].body.wallets, wallets.map((w) => w.address));
    assert.equal(calls[0].body.rpcUrl, "https://rpc.test");
    assert.equal(calls[0].body.encoding, "base64");
    assert.equal(job.stage, "done", job.error);
    assert.equal(job.mint, mint.address);
    assert.deepEqual(job.legs.map((l) => [l.kind, l.walletId, l.status]), [["create", "w_0", "confirmed"], ["buy", "w_1", "confirmed"]]);
    assert.equal(sent.length, 2);
    assert.equal(sent[1][1].skipPreflight, false);
    // The job's copies of the keys are gone.
    for (const w of wallets) assert.ok(w.secret.every((b) => b === 0));
  });

  test("fast mode sends the buys without preflight", async () => {
    const { job, sent } = await run({ mode: "fast" });
    assert.equal(job.stage, "done", job.error);
    assert.equal(sent[1][1].skipPreflight, true);
  });

  test("safe mode holds the buys when the create fails", async () => {
    const { job, sent } = await run({ statuses: () => ({ err: { InstructionError: [0, "Custom"] } }) });
    assert.equal(job.stage, "failed");
    assert.equal(sent.length, 1);
    assert.equal(job.legs[1].status, "skipped");
  });
});

describe("an EVM launch job", () => {
  const secret = Uint8Array.from(Array(32).fill(7));
  const deployer = evmAddressOfKey(secret);
  const FACTORY = `0x${"f".repeat(40)}`;
  const HASHES = [`0x${"1".repeat(64)}`, `0x${"2".repeat(64)}`];

  /** pons on Robinhood Chain: an approve and the launch; `outcome` is what the receipt of each says. */
  async function run(outcome) {
    const tx = (stage) => ({ stage, from: deployer, chainId: 4663, to: FACTORY, data: "0x01", value: "0x0", gas: "0x5208", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x0" });
    const launch = createLaunch(
      { launchBase: "https://router.test/launch", apiKey: "k", launchRpcUrl: "https://rpc.test", evmRpc: { robinhood: { http: "https://rpc.test" } } },
      {
        solana: {},
        evm: {
          signAndSend: async (_chain, _wallet, txs) => HASHES.slice(0, txs.length),
          confirm: async (_chain, hash) => {
            const code = outcome[HASHES.indexOf(hash)];
            if (code) throw new EvmError(code, code === "timeout" ? "Not confirmed yet: check the explorer" : "The swap failed on-chain (reverted)");
          },
        },
        fetch: async () => new Response(JSON.stringify({ ok: true, data: { factory: FACTORY, unsignedTxs: [tx("setup"), tx("launch")] } })),
      },
    );
    const { id } = launch.start(
      { chain: "robinhood", platform: "pons", amounts: [0], token: TOKEN },
      [{ id: "w_0", family: "evm", address: deployer, secret: Uint8Array.from(secret) }],
    );
    let job;
    for (let i = 0; i < 200 && !(job = launch.job(id)).done; i++) await new Promise((r) => setTimeout(r, 5));
    return job;
  }

  test("both landed: done", async () => {
    const job = await run([null, null]);
    assert.equal(job.stage, "done", job.error);
  });

  test("no receipt in time is not a failure: the launch may still land", async () => {
    const job = await run([null, "timeout"]);
    assert.deepEqual(job.legs.map((l) => l.status), ["confirmed", "unknown"]);
    assert.equal(job.stage, "partial");
    assert.equal(job.error, null);
    assert.match(job.log.at(-1), /not confirmed yet/);
  });

  test("Ascend: wrap and approve, then the same launch by its salt", async () => {
    const bodies = [];
    const tx = (stage) => ({ stage, from: deployer, chainId: 99901, to: FACTORY, data: "0x01", value: "0x0", gas: "0x5208", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x0" });
    const launch = createLaunch(
      { launchBase: "https://router.test/launch", apiKey: "k", launchRpcUrl: "https://rpc.test", evmRpc: { elysium: { http: "https://rpc.test" } } },
      {
        solana: {},
        evm: { signAndSend: async (_c, _w, txs) => HASHES.slice(0, txs.length), confirm: async () => ({}) },
        fetch: async (_url, init) => {
          if (!init?.body) return new Response(JSON.stringify({ ok: true, data: { platforms: [] } }));
          bodies.push(JSON.parse(init.body));
          const first = bodies.length === 1;
          return new Response(JSON.stringify({ ok: true, data: {
            factory: FACTORY, salt: "0xabc", hookPad: { next: first ? "launch" : null }, unsignedTxs: first ? [tx("wrap"), tx("approve")] : [tx("launch")],
          } }));
        },
      },
    );
    const { id } = launch.start(
      { chain: "elysium", platform: "ascend", amounts: [0], token: TOKEN },
      [{ id: "w_0", family: "evm", address: deployer, secret: Uint8Array.from(secret) }],
    );
    let job;
    for (let i = 0; i < 200 && !(job = launch.job(id)).done; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(job.stage, "done", job.error);
    assert.deepEqual(job.legs.map((l) => l.kind), ["wrap", "approve", "launch"]);
    assert.deepEqual(bodies.map((b) => b.salt), [undefined, "0xabc"]);
  });

  test("a launch that reverted failed", async () => {
    const job = await run([null, "reverted"]);
    assert.deepEqual(job.legs.map((l) => l.status), ["confirmed", "failed"]);
    assert.equal(job.stage, "failed");
    assert.match(job.error, /launch did not land/);
  });
});
