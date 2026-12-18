/**
 * The chain's verdict on a claim before the wallet is asked to send it (monkey-trading/console#637): a claim the contract refuses, such as
 * one inside the vault's review period or past its daily limit, is refused here, with the revert that names why, so the user pays no gas
 * for a transaction a wallet would let them confirm against its own failed check.
 */

import type { Hex } from "viem";

import { isRevert } from "./provider-errors";
import { WALLET_READ_MS, withinMs } from "./serialized-provider";
import type { Eip1193Provider } from "./provider-wallet";

/**
 * Calls `data` on `to` from `from` at the latest block through the wallet's provider, and rejects with the revert when the call reverts.
 * Any other failure of the read resolves, leaving the decision to the wallet's own check and the chain.
 */
export async function preflight(provider: Eip1193Provider, from: string, to: string, data: Hex): Promise<void> {
  try {
    await withinMs(provider, { method: "eth_call", params: [{ from, to, data }, "latest"] }, WALLET_READ_MS);
  } catch (error) {
    if (isRevert(error)) throw error;
  }
}
