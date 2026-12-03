/**
 * Moving a sub-account's USDC to its owner after the vault's exit paid its claim there: the
 * clone's `sweep`, which pays only the owner, and, when no clone stands at the address yet, the
 * factory's `deploy`, which anyone may call (monkey-trading/console#571).
 */

import { decodeAbiParameters, encodeFunctionData, parseAbi, type Hex } from "viem";

import { derivedSubAccounts } from "./sub-account-address";
import { hexOf, type Eip1193Provider, type WalletChain } from "./provider-wallet";
import { WALLET_READ_MS, withinMs } from "./serialized-provider";
import type { Address } from "./types";
import type { Progress } from "./wallet";

const SUB_ACCOUNT = parseAbi(["function sweep(address token) returns (uint256)", "function owner() view returns (address)"]);
const FACTORY = parseAbi(["function deploy(address owner, uint256 index) returns (address account)"]);
const ERC20 = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

/** What a sub-account holds that its owner can sweep. */
export interface SweepStanding {
  /** The USDC at the sub-account's address, in the token's base units. */
  balance: bigint;
  /** Whether a clone stands there, which a sweep needs. */
  deployed: boolean;
}

/** Sweeps the sub-accounts of one owner. */
export interface SweepWallet {
  /** The addresses the wallet's sub-accounts take, by index, derived with no node; null when the build names no factory. */
  derived(): { index: number; account: string }[] | null;
  /** The USDC at `account` and whether a clone stands there; read from the chain, never the node. */
  standing(account: string): Promise<SweepStanding>;
  /** Sweeps `account`'s USDC to the owner, deploying the clone first when none stands there; resolves with the sweep's transaction hash. */
  sweep(account: string, index: number, progress: Progress, current?: () => boolean): Promise<string>;
}

type Send = (to: string, data: Hex, action: string, progress: Progress) => Promise<string>;

export class ProviderSweep implements SweepWallet {
  constructor(private readonly owner: Address, private readonly chain: WalletChain, private readonly provider: Eip1193Provider, private readonly send: Send) {}

  private usdc(): Hex {
    if (this.chain.usdc === null) throw new Error("This version of the app names no USDC token, so a sub-account's funds cannot be read.");
    return hexOf(this.chain.usdc);
  }

  derived(): { index: number; account: string }[] | null {
    const factory = this.chain.subAccountFactory;
    return factory === null || factory === undefined ? null : derivedSubAccounts(factory, this.owner);
  }

  async standing(account: string): Promise<SweepStanding> {
    const read = async (to: string, data: Hex) => hexOf(await withinMs(this.provider, { method: "eth_call", params: [{ to, data }, "latest"] }, WALLET_READ_MS));
    const [balance] = decodeAbiParameters([{ type: "uint256" }], await read(this.usdc(), encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [hexOf(account)] })));
    // A clone answers `owner()`, an address with no code answers nothing; WalletConnect sessions allow `eth_call` but not `eth_getCode`.
    const owner = await read(account, encodeFunctionData({ abi: SUB_ACCOUNT, functionName: "owner" }));
    return { balance, deployed: owner !== "0x" };
  }

  async sweep(account: string, index: number, progress: Progress, current: () => boolean = () => true): Promise<string> {
    const { deployed } = await this.standing(account);
    if (!current()) throw new Error("The wallet connection changed, so the sweep was not sent.");
    if (!deployed) {
      const factory = this.chain.subAccountFactory;
      if (factory === null || factory === undefined) throw new Error("This version of the app does not know where sub-accounts are created, so this one cannot be swept.");
      await this.send(factory, encodeFunctionData({ abi: FACTORY, functionName: "deploy", args: [hexOf(this.owner), BigInt(index)] }), "create the sub-account's sweep contract", progress);
      if (!current()) throw new Error("The wallet connection changed, so the sweep was not sent.");
    }
    return this.send(account, encodeFunctionData({ abi: SUB_ACCOUNT, functionName: "sweep", args: [this.usdc()] }), "move the sub-account's USDC to your wallet", progress);
  }
}
