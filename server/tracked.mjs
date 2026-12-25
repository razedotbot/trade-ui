/**
 * The wallets the tracker follows: an address, the chains to follow it on and
 * a label, kept encrypted in the vault. Their trades come to the browser
 * straight from the API's `wallet` channel (src/app/tracker/); the server only
 * keeps the list.
 */
import crypto from "node:crypto";
import { AppError, cleanText } from "./common.mjs";
import { isEvmAddress, isSolanaAddress } from "./keys.mjs";

export class TrackedError extends AppError {}

const bad = (m) => new TrackedError("bad_request", m);

/** A tracked wallet request → the entry to keep. Throws a 400. */
export function checkTracked(body, chains, { partial = false } = {}) {
  const out = {};
  if (!partial) {
    const address = String(body?.address ?? "").trim();
    if (isSolanaAddress(address)) out.family = "sol";
    else if (isEvmAddress(address)) out.family = "evm";
    else throw bad("Not a wallet address");
    out.address = out.family === "evm" ? address.toLowerCase() : address;
  }
  if (!partial || body.chains !== undefined) {
    const list = Array.isArray(body.chains) ? [...new Set(body.chains.map(String))] : [];
    if (!list.length) throw bad("Pick the chains to follow it on");
    for (const c of list) if (!chains.includes(c)) throw bad("Unknown chain");
    out.chains = list;
  }
  if (!partial || body.label !== undefined) out.label = cleanText(body.label, 40);
  return out;
}

const wrongFamily = (family, chains) => (family === "sol" ? chains.some((c) => c !== "sol") : chains.includes("sol"));
const familyText = (family) => (family === "sol" ? "A Solana wallet trades on Solana only" : "An EVM wallet trades on the EVM chains");

/**
 * @param {{ vault: import("./vault.mjs").Vault, chains: string[], now?: () => number }} deps
 */
export function createTracked({ vault, chains, now = Date.now }) {
  const need = () => {
    if (!vault.unlocked) throw new TrackedError("locked", "Locked: enter your password", 401);
  };
  return {
    list() {
      need();
      return vault.records("tracked");
    },
    async add(body) {
      need();
      const t = checkTracked(body, chains);
      if (wrongFamily(t.family, t.chains)) throw bad(familyText(t.family));
      const entry = { id: `t_${crypto.randomBytes(8).toString("hex")}`, ...t, createdAt: now() };
      await vault.updateRecords("tracked", (list) => {
        if (list.some((x) => x.address === entry.address)) throw new TrackedError("exists", "That wallet is followed already", 409);
        list.push(entry);
      });
      return entry;
    },
    async update(id, body) {
      need();
      const patch = checkTracked(body, chains, { partial: true });
      return vault.updateRecords("tracked", (list) => {
        const x = list.find((y) => y.id === id);
        if (!x) throw new TrackedError("not_found", "Not followed", 404);
        if (patch.chains && wrongFamily(x.family, patch.chains)) throw bad(familyText(x.family));
        Object.assign(x, patch);
        return x;
      });
    },
    async remove(id) {
      need();
      await vault.updateRecords("tracked", (list) => {
        const i = list.findIndex((y) => y.id === id);
        if (i < 0) throw new TrackedError("not_found", "Not followed", 404);
        list.splice(i, 1);
      });
    },
  };
}
