/**
 * A `Wallet` over any EIP-1193 provider, an injected browser wallet or a WalletConnect session: it
 * keeps the wallet on the deployment's chain, signs the engine's typed data with
 * `eth_signTypedData_v4`, and sends the vault's deposit and claim transactions. Chain reads go
 * through the same provider, so nothing but the wallet's own chain provider sees them.
 */

import { decodeFunctionResult, encodeFunctionData, getTypesForEIP712Domain, isHex, parseAbi, recoverTypedDataAddress, serializeTypedData, type Hex } from "viem";

import { fixedFromWire, type Fixed } from "../fixed";
import { isWholeUsdc, USDC_UNIT } from "../vault";
import { withdrawalFailure } from "./claim-refusal";
import type { EntitlementProof } from "./emissions";
import type { TypedRequest } from "./eip712";
import { claimEmissionsTx, emissionsClaimedRead, suggestMonkeyToken, suggestTokenAsset } from "./provider-monkey";
import { unknownChain, walletError } from "./provider-errors";
import { usdcBalanceRead, vaultDepositsRead } from "./provider-balance";
import { ProviderExit } from "./provider-exit";
import { ProviderSweep } from "./sub-account-sweep";
import { ProviderDeployment } from "./provider-registry";
import { ProviderGovernance } from "./provider-governance";
import { ProviderStaking } from "./provider-staking";
import { waitMined, type StuckVerdict } from "./receipts";
import { serialized, WALLET_READ_MS, withinMs } from "./serialized-provider";
import type { StakingWallet } from "./staking";
import type { Address, SignedWithdrawal } from "./types";
import type { Progress, SignRequest, UsdcBalance, Wallet } from "./wallet";

/** The part of an EIP-1193 provider the wallet uses. Most methods take an array; `wallet_watchAsset` takes its `{ type, options }` object directly. */
export interface Eip1193Provider {
  request(args: { method: string; params?: readonly unknown[] | { type: string; options: Record<string, unknown> } }): Promise<unknown>;
}

/** The deployment the wallet acts on. */
export interface WalletChain {
  chainId: number;
  vault: string;
  /** The USDC token the vault takes; null when the build names none, and then deposits are refused. */
  usdc: string | null;
  /** A name and RPC URL to offer the wallet when it does not know the chain, such as a local Anvil chain; null when it must know it. */
  add: { name: string; rpcUrl: string } | null;
  /** The staking contract; null or absent when the build names none, and then staking is refused. */
  staking?: string | null;
  /** The operator registry; null or absent when the build names none, and then nothing reads it. */
  registry?: string | null;
  /** The MONKEY minter, which takes emissions claims and names the token; null or absent when the build names none, and then MONKEY claims are refused. */
  minter?: string | null;
  subAccountFactory?: string | null; // creates the clone a sweep needs when none stands at the address; null or absent when the build names none
}

export interface ProviderWalletDeps {
  /** Resolves after `ms` milliseconds; the wallet polls for receipts with it. */
  wait(ms: number): Promise<void>;
  /** Ends the wallet's connection, such as a WalletConnect session; absent when there is nothing to end. */
  disconnect?: () => Promise<void>;
  /** A dev build's check that sent transaction `hash` from `account` waits behind a nonce the chain has not reached, and its move past it (monkey-trading/console#291, #304); absent elsewhere. */
  stuck?: (hash: string, account: string) => Promise<StuckVerdict>;
}

const ERC20 = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const VAULT = parseAbi([
  "function deposit(uint256 amount) returns (uint256)",
  "struct Withdrawal { address account; uint256 amount; uint64 nonce; uint64 approvedSeq; uint64 signerEpoch; uint64 issuedAt; uint64 expiresAt; }",
  "function withdraw(Withdrawal withdrawal, uint64 checkpointSeq, bytes32[] siblings, bytes signature)",
  "function usedNonces(address account, uint64 nonce) view returns (bool)",
]);

const NO_TRANSACTION = `0x${"0".repeat(64)}`;

const hex = (n: number) => `0x${n.toString(16)}`;

/** `value` as `0x` hex, as viem's encoders take it. Error cases: it is not hex, which a wallet or the node answered wrongly. */
export function hexOf(value: unknown): Hex {
  if (typeof value !== "string" || !isHex(value)) throw new Error(`Your wallet or the server returned an unexpected value: ${String(value)}.`);
  return value;
}

/** USDC base units for `amount`, which must be a whole number of them. */
function usdcUnits(amount: Fixed): bigint {
  if (amount <= 0n || !isWholeUsdc(amount)) throw new Error("Enter an amount above zero with no more than 6 decimal places.");
  return amount / USDC_UNIT;
}

/** Normalises a 65-byte signature's `v` to 27 or 28, as the engine reads it; some wallets return 0 or 1. */
export function normaliseSignature(signature: string): Hex {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error("Your wallet returned a signature of the wrong length.");
  const v = parseInt(signature.slice(130), 16);
  const fixed = v === 0 || v === 1 ? v + 27 : v;
  if (fixed !== 27 && fixed !== 28) throw new Error("Your wallet returned a signature that this app cannot read.");
  return hexOf(`${signature.slice(0, 130)}${fixed.toString(16)}`);
}

export class ProviderWallet implements Wallet {
  /** The WalletConnect session topic, set by that connector's wallet so the console can persist the connection choice on adoption. */
  topic?: string;
  /** The staking and distribution calls. */
  readonly staking: StakingWallet;
  /** The vote contract's reads and the vote. */
  readonly governance: ProviderGovernance;
  readonly chainReads: ProviderDeployment; // the vault's and the operator registry's reads
  readonly exit: ProviderExit; // the vault's exit, which needs no node
  readonly sweep: ProviderSweep; // a sub-account's USDC to this wallet after the exit paid it there

  /** The wallet's provider, asked one request at a time. */
  private readonly provider: Eip1193Provider;

  constructor(
    readonly address: Address,
    readonly label: string,
    provider: Eip1193Provider,
    private readonly chain: WalletChain,
    private readonly deps: ProviderWalletDeps,
  ) {
    this.provider = serialized(provider);
    this.staking = new ProviderStaking(address, chain, this.provider, { send: (to, data, action, progress) => this.send(to, data, action, progress), ensureChain: () => this.ensureChain() });
    this.governance = new ProviderGovernance(chain.chainId, this.provider, (to, data, action, progress) => this.send(to, data, action, progress));
    this.chainReads = new ProviderDeployment(chain, this.provider);
    this.exit = new ProviderExit(address, chain, this.provider, (data, action, progress) => this.send(chain.vault, data, action, progress));
    this.sweep = new ProviderSweep(address, chain, this.provider, (to, data, action, progress) => this.send(to, data, action, progress));
  }

  /** The exit for another account of this wallet, such as a sub-account. */ exitFor(account: Address): ProviderExit { return new ProviderExit(account, this.chain, this.provider, (data, action, progress) => this.send(this.chain.vault, data, action, progress), this.exit.scan); }

  /**
   * Puts the wallet on the deployment's chain, offering to add a chain it does not know when the
   * build names its RPC URL. A wallet that answers an unknown chain with a plain server error (-32603)
   * is offered the chain the same way as one that answers EIP-3085's 4902.
   * Error cases:
   * - the user declines, or the wallet stays on another chain
   */
  async ensureChain(): Promise<void> {
    const current = Number(await withinMs(this.provider, { method: "eth_chainId" }, WALLET_READ_MS));
    if (current === this.chain.chainId) return;
    const chainId = hex(this.chain.chainId);
    try {
      await this.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (error) {
      if (!unknownChain(error) || this.chain.add === null) throw walletError(error, `switch to chain ${this.chain.chainId}`);
      const { name, rpcUrl } = this.chain.add;
      try {
        await this.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: name, rpcUrls: [rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } }] });
      } catch (cause) {
        throw walletError(cause, `add chain ${this.chain.chainId}`);
      }
      // Adding a chain does not always move the wallet onto it; the chain read below decides.
      await this.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] }).catch(() => undefined);
    }
    const after = Number(await withinMs(this.provider, { method: "eth_chainId" }, WALLET_READ_MS));
    if (after !== this.chain.chainId) throw new Error(`Your wallet is connected to chain ${after}. Switch it to chain ${this.chain.chainId} to continue.`);
  }

  /**
   * Offers to add the vault's USDC token to the wallet so its balance shows there; resolves true
   * only when the wallet added it. Best-effort: a wallet without `wallet_watchAsset`, a user who
   * declines, or a wallet that answers false resolves false and nothing else changes.
   */
  async suggestUsdc(): Promise<boolean> {
    return suggestTokenAsset(() => this.ensureChain(), this.provider, this.chain.usdc, "USDC", 6);
  }

  /** Claims this account's MONKEY emissions for what the proof entitles it to; error cases as `claim`. */
  async claimEmissions(proof: EntitlementProof, progress: Progress = () => undefined): Promise<string> {
    return claimEmissionsTx(this.address, this.chain.minter ?? null, (to, data, action, p) => this.send(to, data, action, p), proof, progress);
  }

  /** The minter's record of this account's MONKEY and the vault's latest checkpoint; a background read, refused when the wallet sits on another chain. */
  async emissionsClaimed(): Promise<{ claimed: bigint; latestSeq: number }> {
    return emissionsClaimedRead(this.address, this.chain, this.provider);
  }

  /** Offers to add the minter's MONKEY token to the wallet; best-effort, as `suggestUsdc`. */
  async suggestMonkey(): Promise<boolean> { return suggestMonkeyToken(() => this.ensureChain(), this.chain, this.provider); }

  /** The wallet's USDC and the vault's recent deposits to it, read without a chain switch; see `usdcBalanceRead` and `vaultDepositsRead`. */
  usdcBalance(): Promise<UsdcBalance> { return usdcBalanceRead(this.address, this.chain, this.provider); }
  vaultDeposits() { return vaultDepositsRead(this.address, this.chain, this.provider); }
  /**
   * Error cases:
   * - the request is for another chain or vault than the deployment's, or the wallet is on another chain
   * - the user declines, or the wallet returns a signature that does not recover to this account
   */
  async sign(request: SignRequest): Promise<string> {
    const { domain } = request.typed;
    if (domain.chainId !== this.chain.chainId || domain.verifyingContract.toLowerCase() !== this.chain.vault.toLowerCase()) {
      throw new Error("The request names a different chain or vault from this app's, so it was not signed.");
    }
    await this.ensureChain();
    let signature: Hex;
    try {
      // A wallet hashes the domain with the `EIP712Domain` fields the typed data lists, and viem serializes only those.
      const withDomain = { ...request.typed, types: { EIP712Domain: getTypesForEIP712Domain({ domain }), ...request.typed.types } };
      const raw = await this.provider.request({ method: "eth_signTypedData_v4", params: [this.address, serializeTypedData(viemTyped(withDomain))] });
      signature = normaliseSignature(String(raw));
    } catch (error) {
      throw walletError(error, "sign");
    }
    const signer = await recoverTypedDataAddress({ ...viemTyped(request.typed), signature });
    if (signer.toLowerCase() !== this.address) throw new Error("Your wallet signed with a different account from the connected one, so the signature was not sent.");
    return signature;
  }

  /**
   * Error cases:
   * - the build names no USDC token, or the amount is not a positive whole number of USDC base units, or exceeds the wallet's USDC
   * - the user declines a transaction, or one reverts or is not confirmed after 180 receipt polls a second apart
   */
  async deposit(amount: Fixed, progress: Progress = () => undefined): Promise<string> {
    const units = usdcUnits(amount);
    const usdc = this.chain.usdc;
    if (usdc === null) throw new Error("Deposits are not available in this version of the app because no USDC token is configured.");
    await this.ensureChain();
    const owner = hexOf(this.address);
    const vault = hexOf(this.chain.vault);
    const balance = await this.read(usdc, encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [owner] }), "balanceOf");
    if (balance < units) throw new Error("Your wallet holds less USDC than the amount entered.");
    const allowance = await this.read(usdc, encodeFunctionData({ abi: ERC20, functionName: "allowance", args: [owner, vault] }), "allowance");
    if (allowance < units) await this.send(usdc, encodeFunctionData({ abi: ERC20, functionName: "approve", args: [vault, units] }), "approve the vault", progress);
    return this.send(this.chain.vault, encodeFunctionData({ abi: VAULT, functionName: "deposit", args: [units] }), "deposit", progress);
  }

  /**
   * Error cases:
   * - the authorization is for another account or deployment, or has no typed authorization
   * - the user declines, or the transaction reverts or is not confirmed after 180 receipt polls a second apart
   */
  async claim(withdrawal: SignedWithdrawal, progress: Progress = () => undefined): Promise<string> {
    const auth = withdrawal.authorization;
    if (auth === undefined || withdrawal.approved_seq === undefined) throw new Error("The withdrawal is not yet ready to be claimed.");
    const mine = withdrawal.account.toLowerCase() === this.address && withdrawal.chain_id === this.chain.chainId && withdrawal.vault.toLowerCase() === this.chain.vault.toLowerCase();
    if (!mine) throw new Error("This withdrawal is for a different account or app.");
    await this.ensureChain();
    const data = encodeFunctionData({
      abi: VAULT, functionName: "withdraw",
      args: [
        { account: hexOf(this.address), amount: usdcUnits(fixedFromWire(withdrawal.amount)), nonce: BigInt(withdrawal.nonce), approvedSeq: BigInt(withdrawal.approved_seq), signerEpoch: BigInt(auth.signer_epoch), issuedAt: BigInt(auth.issued_at), expiresAt: BigInt(auth.expires_at) },
        BigInt(auth.checkpoint_seq), auth.siblings.map(hexOf), hexOf(withdrawal.signature),
      ],
    });
    return this.send(this.chain.vault, data, "claim the withdrawal", progress).catch((error: unknown) => { throw withdrawalFailure(error); });
  }

  /** Ends the wallet's connection where it has one to end. */
  async disconnect(): Promise<void> { await this.deps.disconnect?.(); }

  /**
   * Whether the vault has paid this account's payout `nonce`. A read in the background, so a wallet
   * on another chain is not asked to switch; the read is refused instead.
   * Error cases:
   * - the wallet is on another chain than the deployment's
   */
  async claimed(nonce: number): Promise<boolean> {
    const current = Number(await withinMs(this.provider, { method: "eth_chainId" }, WALLET_READ_MS));
    if (current !== this.chain.chainId) throw new Error(`your wallet is connected to chain ${current}, not chain ${this.chain.chainId}`);
    const data = encodeFunctionData({ abi: VAULT, functionName: "usedNonces", args: [hexOf(this.address), BigInt(nonce)] });
    const result = hexOf(await withinMs(this.provider, { method: "eth_call", params: [{ to: this.chain.vault, data }, "latest"] }, WALLET_READ_MS));
    return decodeFunctionResult({ abi: VAULT, functionName: "usedNonces", data: result });
  }

  private async read(to: string, data: Hex, functionName: "balanceOf" | "allowance"): Promise<bigint> {
    const result = hexOf(await withinMs(this.provider, { method: "eth_call", params: [{ to, data }, "latest"] }, WALLET_READ_MS));
    return decodeFunctionResult({ abi: ERC20, functionName, data: result });
  }

  /**
   * Sends a transaction from this account on the deployment's chain and waits for it to be mined
   * successfully. The wallet is put on the chain again right before the send, and the transaction
   * names the chain, so a wallet that moved to another one meanwhile refuses it. A wallet that cannot
   * return receipts is refused before anything is sent, so the console never leaves a sent
   * transaction unconfirmed for want of the read.
   */
  private async send(to: string, data: Hex, action: string, progress: Progress): Promise<string> {
    try {
      await withinMs(this.provider, { method: "eth_getTransactionReceipt", params: [NO_TRANSACTION] }, WALLET_READ_MS);
    } catch (error) {
      throw walletError(error, `check transactions, so it was not asked to ${action}`);
    }
    await this.ensureChain();
    progress(`Confirm the request in your wallet to ${action}.`);
    let hash: string;
    try {
      hash = String(await this.provider.request({ method: "eth_sendTransaction", params: [{ from: this.address, to, data, chainId: hex(this.chain.chainId) }] }));
    } catch (error) {
      throw walletError(error, action);
    }
    progress(`Waiting for your transaction to ${action} to be confirmed on chain.`);
    const { stuck } = this.deps;
    await waitMined((txHash) => withinMs(this.provider, { method: "eth_getTransactionReceipt", params: [txHash] }, WALLET_READ_MS), hash, action, this.deps.wait, stuck && (() => stuck(hash, this.address)));
    return hash;
  }
}

/** The typed data in viem's shape; the engine's types and messages are its plain JSON form. */
function viemTyped(typed: TypedRequest): Parameters<typeof serializeTypedData>[0] {
  // `TypedRequest` holds exactly the fields viem reads: domain, types, primaryType and message.
  return typed as unknown as Parameters<typeof serializeTypedData>[0];
}
