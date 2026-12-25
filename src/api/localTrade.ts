/**
 * `trade.execute` in Trade UI: on Solana the swap runs on the Raze Solana
 * router, on the EVM chains (Ethereum, BNB Chain, Base, Robinhood, Arc,
 * X Layer, Monad, Elysium) on the Raze EVM router (src/lib/evm/trade.ts). The router quotes, the server builds that quote for
 * the wallet, signs it with the key in the vault and sends it. Resolves once
 * the transaction is confirmed.
 */
import { isEvmChain, type ChainId } from "../lib/chains";
import { executeEvmTrade } from "../lib/evm/trade";
import { mintDecimals, tokenBalanceRaw } from "../lib/swap/client";
import { executeSwap, NotAccepted, swapErrorText, type SwapSigner } from "../lib/swap/execute";
import type { QuoteView } from "../lib/swap/quote";
import { planTrade, type TradeBody } from "../lib/swap/plan";
import { signingWallet } from "./vaultWallets";

export type { TradeBody };

export const DEFAULT_SLIPPAGE_BPS = 100;

/** A slippage setting as a trade takes it: whole bps, 0 to 100%. */
export function clampSlippageBps(bps: number | undefined): number {
  return Number.isFinite(bps) ? Math.min(10_000, Math.max(0, Math.round(bps!))) : DEFAULT_SLIPPAGE_BPS;
}

function solanaSigner(walletId: string): SwapSigner {
  const w = signingWallet(walletId, "sol");
  return { kind: "vault", walletId: w.id, owner: w.address };
}

/** Sends one trade from one wallet of the vault on `chain`; resolves with its
 *  signature once it is confirmed. On Solana `accept` is asked about the quote
 *  first; on no, it rejects with NotAccepted. */
export async function executeLocalTrade(trade: TradeBody, chain: ChainId, accept: (q: QuoteView) => boolean): Promise<{ signature: string }> {
  const body = { ...trade, slippageBps: clampSlippageBps(trade.slippageBps) };
  if (isEvmChain(chain)) return executeEvmTrade(chain, body);
  const signer = solanaSigner(body.walletId);
  try {
    const plan = await planTrade(body, {
      decimals: mintDecimals,
      balanceRaw: (mint) => tokenBalanceRaw(signer.owner, mint),
    });
    const fee = body.transactionsFeeLamports;
    const { signature } = await executeSwap(signer, {
      ...plan,
      slippageBps: body.slippageBps,
      priorityFeeLamports: typeof fee === "number" && Number.isFinite(fee) && fee >= 0 ? Math.floor(fee) : undefined,
    }, { accept });
    return { signature };
  } catch (e) {
    if (e instanceof NotAccepted) throw e;
    throw new Error(swapErrorText(e));
  }
}
