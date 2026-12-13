/**
 * What the two fork proofs share: a throwaway vault, the real market feed and
 * the order engine wired as server.mjs wires them, and a refusal to run
 * against anything but a local node.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../server/config.mjs";
import { Vault } from "../../server/vault.mjs";
import { createMarketFeed } from "../../server/market-feed.mjs";
import { createOrderEngine } from "../../server/orders/engine.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** RAZE_API_KEY and RAZE_API_BASE from the environment or `.env.local`/`.env`. */
export function apiConfig() {
  const c = loadConfig({ root, argv: [], env: { ...process.env } });
  if (!c.apiKey) throw new Error("set RAZE_API_KEY (or put it in .env.local)");
  return c;
}

export function mustBeLocal(url, name) {
  const h = new URL(url).hostname;
  if (h !== "127.0.0.1" && h !== "localhost") throw new Error(`${name} must be a local node, not ${h}: this proof never sends to a live network`);
}

export async function throwawayVault() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trade-ui-fork-"));
  const vault = new Vault({ dir, kdf: { N: 1 << 10, r: 8, p: 1 } });
  await vault.create("fork proof password");
  return { vault, dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

export function engineFor({ vault, solana, quotes, evm, config }) {
  const feed = createMarketFeed(config);
  const engine = createOrderEngine({
    vault, feed, solana, quotes, evm,
    chains: ["sol", "eth", "bsc", "base", "robinhood", "arc", "xlayer", "monad", "elysium"],
    maxSlippageBps: 5000,
    log: (m) => console.log(`  engine: ${m}`),
  });
  return { feed, engine };
}

/** Until order `id` is over (or `ms` pass). */
export async function until(engine, id, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const o = engine.list().find((x) => x.id === id);
    if (o && ["filled", "failed", "cancelled", "unknown"].includes(o.status)) return o;
    if (Date.now() > end) return o;
    await new Promise((r) => setTimeout(r, 250));
  }
}

export const show = (o) => `${o.kind} ${o.status}${o.error ? ` (${o.error})` : ""} tx ${o.fill?.id ?? o.tx?.id ?? "-"} attempts ${o.attempts}`;
