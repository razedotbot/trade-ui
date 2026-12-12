/**
 * Launches on the EVM chains, on the Raze router's launch routes
 * (router.raze.bot/launch/{chain}): every launchpad the router builds whose
 * request this Trade UI can fill with its own data. pons on Robinhood keeps
 * its own path in launch.mjs (its checks pin the factory and the router).
 *
 *   body:    the browser's form → the launchpad's request (`evmLaunchBody`).
 *            Flap's metadata is pinned through Flap's own upload endpoint
 *            (its indexer reads only what is pinned there).
 *   check:   every transaction the router answers, before anything is signed
 *            (`checkedEvmLaunchTxs`): from a wallet of this launch, on this
 *            chain, type 2, a gas limit under the ceiling, a value within what
 *            that wallet was asked to spend plus the launch's fee, to a
 *            contract the router or its catalogue named (never to a wallet or
 *            to the new token), an ERC-20 approve only to such a contract.
 *   send:    the deployer's transactions in order, each confirmed before the
 *            next; a launchpad that answers `next` (an approve or a wrap first)
 *            is built again once they landed; the co-buyers' own buys only
 *            after the receipt of the launch says it succeeded.
 *
 * Not offered, with the reason shown: Four.meme and IGNIX need a create signed
 * by the launchpad's own service with its own API key; Montra's request is not
 * published by the router; co-buys that only exist as an EIP-7702 batch
 * (Flap) are not signed here: Trade UI never delegates a wallet's code.
 */
import { isEvmAddress } from "./keys.mjs";
import { EVM_CHAINS } from "./evm.mjs";

const WEI = 10n ** 18n;
const APPROVE = "0x095ea7b3";
/** A launch transaction asks for far less; Monad charges the whole limit and Flap's launch is ~5.4M there. */
const GAS_CEILING = { monad: 30_000_000n };
const GAS_CEILING_DEFAULT = 16_000_000n;
/** Rounds of build → send before the launch itself: approve or wrap first, then the launch. */
export const MAX_ROUNDS = 3;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const FLAP_UPLOAD_URL = "https://funcs.flap.sh/api/upload";

export class EvmLaunchError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const bad = (m) => new EvmLaunchError("bad_request", m, 400);
const refuse = (why) => new EvmLaunchError("bad_build", `The launch router built something this Trade UI does not sign (${why})`, 502);

/**
 * The launchpads offered, by the router's id. `coBuys`: how the other wallets
 * buy — `bundled` (inside the launch, paid by the deployer, the tokens to
 * each wallet), `after` (each wallet's own buy, sent once the launch landed),
 * `none` (the deployer's dev buy only). `quote`: what the amounts are in.
 */
export const EVM_LAUNCHPADS = {
  flap: { label: "Flap", coBuys: "none", quote: "native", needs: [], note: "Bonding curve with a buy and sell tax to you; Flap pins the metadata" },
  genius: { label: "Genius", coBuys: "none", quote: "genius", needs: ["image", "description"], note: "Bonding curve; quoted in BNB, USDT or USDC" },
  clanker: { label: "Clanker", coBuys: "bundled", quote: "native", needs: ["image"], note: "Uniswap V4 pool; every wallet's buy inside the deploy" },
  uniswapv2: { label: "Uniswap V2", coBuys: "after", quote: "native", needs: [], note: "Raze's own factory: a V2 pair with your liquidity" },
  uniswapv3: { label: "Uniswap V3", coBuys: "after", quote: "native", needs: [], note: "Raze's own factory: a V3 pool with your liquidity" },
  uniswapv4: { label: "Uniswap V4", coBuys: "after", quote: "native", needs: [], note: "Raze's own factory: a V4 pool with your liquidity" },
  doppler: { label: "Doppler", coBuys: "after", quote: "native", needs: ["image"], note: "Doppler multicurve on Uniswap V4; the launch router pins the metadata" },
  lift: { label: "LIFT", coBuys: "after", quote: "usdc", needs: ["image"], note: "LIFT on Uniswap V4, quoted in USDC; the launch router pins the metadata" },
};

/** Launchpads where the launch router pins the metadata JSON unless a URL is given. */
const PINNED = { doppler: true, lift: true };

/** Launchpads the router builds that this Trade UI cannot fill, and why. */
export const EVM_UNSUPPORTED = {
  fourmeme: "needs a create signed by Four.meme's own API (their login), which Trade UI does not have",
  ignix: "needs a launch signed by IGNIX's own service with an IGNIX API key, which Trade UI does not have",
  montra: "the launch router does not publish Montra's request yet",
};

function num(v, what, { min = 0, max = 1_000_000 } = {}) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${what} is not an amount`);
  return n;
}

function bps(v, what, max) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > max) throw bad(`${what}: 0 to ${max / 100}%`);
  return Math.round(n);
}

/** A whole number of `what` between `min` and `max`, or `fallback`. */
function whole(v, what, min, max, fallback) {
  if (v == null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${what} must be a whole number from ${min} to ${max}`);
  return n;
}

/** Native units (18 decimals) as wei, exactly from the decimal text. */
export function toWei(x) {
  // A number's shortest decimal text ("0.3"), not its binary expansion.
  const s = typeof x === "number" ? (/e/i.test(String(x)) ? x.toFixed(18) : String(x)) : String(x);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) throw bad("Not an amount");
  return BigInt(m[1]) * WEI + BigInt((m[2] ?? "").slice(0, 18).padEnd(18, "0") || "0");
}

/**
 * The launchpad's request from the browser's form. `token` is checked
 * already (launch.mjs `tokenOf`). Returns the body and what the checks need.
 *
 * @param {any} form
 * @param {string[]} addresses the launch's wallets, deployer first
 * @param {Record<string, string>} token
 */
export function evmLaunchBody(form, addresses, token) {
  const chain = String(form.chain || "");
  if (!Object.hasOwn(EVM_CHAINS, chain)) throw bad("Unknown chain");
  const platform = String(form.platform || "");
  if (EVM_UNSUPPORTED[platform]) throw bad(`${platform}: ${EVM_UNSUPPORTED[platform]}`);
  const pad = EVM_LAUNCHPADS[platform];
  if (!pad) throw bad("Unknown launchpad");
  const amounts = (Array.isArray(form.amounts) ? form.amounts : []).map((a, i) => num(a, `Amount ${i + 1}`));
  if (amounts.length !== addresses.length) throw bad("One amount per wallet");
  if (pad.coBuys === "none" && amounts.slice(1).some((a) => a > 0)) {
    throw bad(`On ${pad.label} only the deployer buys in the launch: the other wallets buy after it, from the token page`);
  }
  if (pad.needs.includes("image") && !token.image && !(platform in PINNED && token.metadataUri)) throw bad(`${pad.label} needs an image URL`);
  if (pad.needs.includes("description") && !token.description) throw bad(`${pad.label} needs a description`);
  const coBuyers = amounts.slice(1).some((a) => a > 0);
  const slippageBps = whole(form.slippageBps, "Slippage", 0, 5000, coBuyers || amounts[0] > 0 ? 1500 : undefined);
  const name = { name: token.name, symbol: token.symbol };
  const socials = {};
  for (const k of ["twitter", "telegram", "website"]) if (token[k]) socials[k] = token[k];
  const body = { platform, wallets: addresses };
  /** Native wei each wallet may send, beyond the launch fee (the deployer's). */
  const budgets = amounts.map((a) => (pad.quote === "native" ? toWei(a) : 0n));
  let extra = 0n;

  switch (platform) {
    case "flap": {
      const f = form.flap ?? {};
      const buy = bps(Number(f.buyTaxPct ?? 0) * 100, "Buy tax", 1000);
      const sell = bps(Number(f.sellTaxPct ?? 0) * 100, "Sell tax", 1000);
      if (buy === 0 && sell === 0) throw bad("A Flap token needs a buy or a sell tax above 0");
      Object.assign(body, {
        amounts: [amounts[0]],
        wallets: [addresses[0]],
        token: name,
        flap: {
          tokenKind: "tax",
          buyTaxBps: buy,
          sellTaxBps: sell,
          taxDurationSecs: whole(f.taxDays, "Tax duration", 1, 3650, 365) * 86_400,
          antiFarmerDurationSecs: whole(f.antiFarmerMinutes, "Anti-farmer window", 0, 525_600, 0) * 60,
        },
      });
      if (slippageBps != null) body.slippageBps = slippageBps;
      break;
    }
    case "genius": {
      const quote = String(form.quote || "bnb").toLowerCase();
      if (!["bnb", "usdt", "usdc"].includes(quote)) throw bad("Genius quote: BNB, USDT or USDC");
      Object.assign(body, { amounts: [amounts[0]], wallets: [addresses[0]], quote, token: { ...name, description: token.description, image: token.image } });
      if (Object.keys(socials).length) body.socials = socials;
      if (slippageBps != null) body.slippageBps = slippageBps;
      if (quote !== "bnb") budgets[0] = 0n;
      break;
    }
    case "clanker": {
      // One deploy of the deployer pays every buy; each wallet gets its tokens.
      const devBuys = addresses.map((recipient, i) => ({ recipient, amount: amounts[i] })).filter((d) => d.amount > 0);
      Object.assign(body, { wallets: [addresses[0]], token: { ...name, description: token.description, image: token.image } });
      if (devBuys.length) body.devBuys = devBuys;
      if (Object.keys(socials).length) body.socials = socials;
      budgets[0] = budgets.reduce((s, b) => s + b, 0n);
      for (let i = 1; i < budgets.length; i++) budgets[i] = 0n;
      break;
    }
    case "uniswapv2":
    case "uniswapv3":
    case "uniswapv4": {
      const liquidity = num(form.liquidity, "Liquidity");
      if (!(liquidity > 0)) throw bad("A pool needs liquidity: the native coin it opens with");
      Object.assign(body, {
        amounts,
        token: name,
        uniswap: { liquidity, tokenRecipient: addresses[0], lp: form.lp === "creator" ? "creator" : "burn" },
      });
      if (slippageBps != null) body.slippageBps = slippageBps;
      if (coBuyers) body.coBuysAfterLaunch = true;
      extra = toWei(liquidity);
      break;
    }
    case "doppler":
    case "lift": {
      // Without a metadata URL the router pins one from the token's fields.
      Object.assign(body, { amounts, token: { ...name, description: token.description, image: token.image, ...socials } });
      if (token.metadataUri) body.metadataUri = token.metadataUri;
      if (slippageBps != null) body.slippageBps = slippageBps;
      if (coBuyers) body.coBuysAfterLaunch = true;
      if (platform === "lift") body.quote = "usdc";
      break;
    }
    default:
      throw bad("Unknown launchpad");
  }
  budgets[0] += extra;
  return { body, plan: { chain, platform, pad, budgets, coBuyers: pad.coBuys === "after" && coBuyers } };
}

/** Every 0x address in `v` (nested), lowercase. */
function addressesIn(v, out = new Set(), depth = 0) {
  if (depth > 6 || v == null) return out;
  if (typeof v === "string") {
    if (isEvmAddress(v)) out.add(v.toLowerCase());
  } else if (Array.isArray(v)) {
    for (const x of v) addressesIn(x, out, depth + 1);
  } else if (typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (k === "unsignedTxs" || k === "transactions" || k === "stages" || k === "legs") continue;
      addressesIn(x, out, depth + 1);
    }
  }
  return out;
}

function hexBig(v, what) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{0,64}$/.test(v)) throw refuse(what);
  return BigInt(v === "0x" ? "0x0" : v);
}

/** The launch's fee in wei, as the router states it (top level or in the launchpad's block). */
export function launchFeeWei(data, platform) {
  const top = data?.launchFee;
  if (typeof top === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(top)) return BigInt(top);
  const own = data?.[platform]?.launchFeeWei;
  if (typeof own === "string" && /^[0-9]{1,40}$/.test(own)) return BigInt(own);
  return 0n;
}

/**
 * The router's transactions, checked before anything is signed.
 *
 * @param {any} data the router's answer
 * @param {{ chain: string, platform: string, wallets: string[], budgets: bigint[], catalog?: any }} ctx
 * @returns {Array<{ from: string, walletIndex: number, stage: string, to: string, data: string, value: bigint, gas: bigint, maxFeePerGas: bigint, maxPriorityFeePerGas: bigint }>}
 */
export function checkedEvmLaunchTxs(data, ctx) {
  const txs = Array.isArray(data?.unsignedTxs) ? data.unsignedTxs : [];
  if (!txs.length) throw refuse("no transactions");
  if (txs.length > 2 * ctx.wallets.length + 4) throw refuse("too many transactions");
  const chainId = EVM_CHAINS[ctx.chain].chainId;
  if (Number(data.chainId ?? chainId) !== chainId) throw refuse("another chain");
  const wallets = ctx.wallets.map((w) => w.toLowerCase());
  const created = new Set([data.mint, data.predictedToken].filter(isEvmAddress).map((a) => a.toLowerCase()));
  // Contracts the router and its catalogue named; never a wallet of the launch, never the new token.
  const targets = addressesIn(data);
  if (ctx.catalog) addressesIn(ctx.catalog, targets);
  for (const w of wallets) targets.delete(w);
  for (const t of created) targets.delete(t);
  const fee = launchFeeWei(data, ctx.platform);
  const ceiling = GAS_CEILING[ctx.chain] ?? GAS_CEILING_DEFAULT;
  const spent = wallets.map(() => 0n);

  return txs.map((tx, i) => {
    const what = `transaction ${i + 1}`;
    if (!tx || typeof tx !== "object") throw refuse(`${what} malformed`);
    const from = String(tx.from || "").toLowerCase();
    const walletIndex = wallets.indexOf(from);
    if (walletIndex < 0) throw refuse(`${what} from a wallet outside this launch`);
    if (Number(tx.type ?? 2) !== 2) throw refuse(`${what} is not a plain EIP-1559 transaction`);
    if (Number(tx.chainId) !== chainId) throw refuse(`${what} on another chain`);
    if (!isEvmAddress(tx.to) || typeof tx.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(tx.data)) throw refuse(`${what} malformed`);
    const to = tx.to.toLowerCase();
    const input = tx.data.toLowerCase();
    if (input.startsWith(APPROVE)) {
      if (input.length !== 2 + 8 + 128) throw refuse(`${what}: not an approve call`);
      const spender = `0x${input.slice(10 + 24, 10 + 64)}`;
      if (!targets.has(spender)) throw refuse(`${what}: an approval to an unknown spender`);
      if (wallets.includes(to) || created.has(to)) throw refuse(`${what}: an approval on an unexpected contract`);
    } else if (!targets.has(to)) {
      throw refuse(`${what} to a contract the router did not name`);
    }
    const value = hexBig(tx.value ?? "0x0", `${what} value`);
    spent[walletIndex] += value;
    const allowed = (ctx.budgets[walletIndex] ?? 0n) + (walletIndex === 0 ? fee : 0n);
    // 1% over the asked amount: the router rounds a wrap or a fee up.
    if (spent[walletIndex] > allowed + allowed / 100n) throw refuse(`${what} sends more than that wallet was asked to spend`);
    const gas = hexBig(tx.gas, `${what} gas`);
    if (gas <= 0n || gas > ceiling) throw refuse(`${what} gas`);
    return {
      from,
      walletIndex,
      stage: String(tx.stage || (walletIndex === 0 ? "launch" : "buy")),
      to,
      data: input,
      value,
      gas,
      maxFeePerGas: hexBig(tx.maxFeePerGas, `${what} fees`),
      maxPriorityFeePerGas: hexBig(tx.maxPriorityFeePerGas, `${what} fees`),
    };
  });
}

/** Whether the router asks for a private send (Ethereum: from the public mempool anyone can block the launch). */
export function needsPrivateSend(data, platform) {
  const s = data?.[platform]?.send ?? data?.uniswap?.send ?? data?.send;
  if (s == null || s === false) return false;
  const t = typeof s === "string" ? s : JSON.stringify(s);
  return /private|flashbots|builder/i.test(t);
}

/** The launchpad's own block of the answer says another build follows (an approve or a wrap landed first). */
export function nextRound(data, platform) {
  const n = data?.[platform]?.next ?? data?.next;
  return typeof n === "string" && n ? n : null;
}

// ── Flap's metadata ────────────────────────────────────────────────────

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,})$/;
const MUTATION = "mutation Create($file: Upload!, $meta: MetadataInput!) {\n  create(file: $file, meta: $meta)\n}";

/** The image's bytes, from its public URL (PNG, JPEG, GIF or WebP, at most 4 MB). */
export async function fetchImage(url, { fetch: doFetch = fetch } = {}) {
  let r;
  try {
    r = await doFetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw bad("The token image could not be downloaded");
  }
  if (!r.ok) throw bad(`The token image answered HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > IMAGE_MAX_BYTES) throw bad("Images up to 4 MB");
  const type = buf[0] === 0x89 && buf[1] === 0x50 ? "image/png"
    : buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg"
    : buf.subarray(0, 4).toString("latin1") === "GIF8" ? "image/gif"
    : buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp"
    : null;
  if (!type) throw bad("The token image must be a PNG, JPEG, GIF or WebP");
  return { bytes: buf, type };
}

/**
 * Pin the token's metadata where Flap's indexer reads it (Flap's docs: their
 * upload endpoint, a GraphQL multipart call), the image as the file. The
 * creator field stays the zero address: the launch itself names its sender.
 * Returns the CID the launch writes.
 */
export async function flapMetadata(token, { fetch: doFetch = fetch, url = FLAP_UPLOAD_URL } = {}) {
  if (!token.image) throw bad("Flap needs an image");
  const image = await fetchImage(token.image, { fetch: doFetch });
  const ext = image.type.split("/")[1].replace("jpeg", "jpg");
  const form = new FormData();
  form.append("operations", JSON.stringify({
    query: MUTATION,
    variables: {
      file: null,
      meta: {
        website: token.website || null,
        twitter: token.twitter || null,
        telegram: token.telegram || null,
        description: token.description || "",
        creator: "0x0000000000000000000000000000000000000000",
      },
    },
  }));
  form.append("map", JSON.stringify({ 0: ["variables.file"] }));
  form.append("0", new Blob([image.bytes], { type: image.type }), `image.${ext}`);
  let r;
  try {
    r = await doFetch(url, { method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new EvmLaunchError("flap_upload", "Flap's metadata upload is unreachable: nothing was sent", 502);
  }
  let j = null;
  try {
    j = await r.json();
  } catch {
    /* below */
  }
  const cid = String(j?.data?.create || "").replace(/^ipfs:\/\//, "");
  if (r.status !== 200 || !CID.test(cid)) {
    const said = j?.errors?.[0]?.message ? `: ${String(j.errors[0].message).slice(0, 160)}` : "";
    throw new EvmLaunchError("flap_upload", `Flap's metadata upload gave no CID (HTTP ${r.status})${said}: nothing was sent`, 502);
  }
  return cid;
}
