/**
 * The staking contract's and the vault's distribution transactions over an EIP-1193 provider, and
 * the chain reads that show an account's standing. `provider-wallet.ts` holds one per wallet.
 */

import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";

import { claimFailure } from "./claim-refusal";
import type { DistributionProof } from "./stats-types";
import { hexOf, type Eip1193Provider, type WalletChain } from "./provider-wallet";
import { WALLET_READ_MS, withinMs } from "./serialized-provider";
import type { StakeDelegations, StakingPosition, StakingWallet } from "./staking";
import type { Progress } from "./wallet";

/** A minter that has not deployed its token yet names the zero address. */
const NO_TOKEN = "0x0000000000000000000000000000000000000000";

const ERC20 = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
// `Staking.sol`; `unstakes` is the public getter of its `Unstake { amount, claimableAt }` struct, and
// the delegation calls are monkey-trading/engine#586's.
const STAKING = parseAbi([
  "struct Delegation { address candidate; uint256 amount; }",
  "function stake(uint256 amount)",
  "function startUnstake(uint256 amount)",
  "function completeUnstake()",
  "function delegate(address candidate, uint256 amount)",
  "function undelegate(address candidate, uint256 amount)",
  "function redelegate(address from, address to, uint256 amount)",
  "function stakes(address account) view returns (uint256)",
  "function unstakes(address account) view returns (uint256 amount, uint256 claimableAt)",
  "function delegationsOf(address account) view returns (Delegation[])",
  "function delegatedStake(address account) view returns (uint256)",
]);
const VAULT = parseAbi([
  "function claimDistribution(address account, uint256 entitled, uint64 checkpointSeq, bytes32[] siblings) returns (uint256)",
  "function distributionsClaimed(address account) view returns (uint256)",
  "function latestSeq() view returns (uint64)",
]);

const MINTER = parseAbi(["function monkey() view returns (address)"]);

/** How the wallet sends a transaction and waits for it to mine, and puts itself on the deployment's chain. */
export interface StakingTransport {
  send(to: string, data: Hex, action: string, progress: Progress): Promise<string>;
  /** `send` for a claim, which is first called on the chain so a refusal costs no gas. */
  claim(to: string, data: Hex, action: string, progress: Progress): Promise<string>;
  ensureChain(): Promise<void>;
}

export class ProviderStaking implements StakingWallet {
  /** The MONKEY token, read from the minter once it has one. */
  private token: Hex | null = null;

  constructor(
    private readonly address: string,
    private readonly chain: WalletChain,
    private readonly provider: Eip1193Provider,
    private readonly transport: StakingTransport,
  ) {}

  private staking(): string {
    if (this.chain.staking === undefined || this.chain.staking === null) throw new Error("Staking is not currently available.");
    return this.chain.staking;
  }

  private stakingAddress(): string | null {
    return this.chain.staking ?? null;
  }

  private async call(to: string, data: Hex): Promise<Hex> {
    return hexOf(await withinMs(this.provider, { method: "eth_call", params: [{ to, data }, "latest"] }, WALLET_READ_MS));
  }

  /** The minter's MONKEY token, or null while the build names no minter or the minter names the zero address, which is read again next time. */
  private async tokenAddress(): Promise<Hex | null> {
    if (this.token === null) {
      const minter = this.chain.minter ?? null;
      if (minter === null) return null;
      const data = encodeFunctionData({ abi: MINTER, functionName: "monkey" });
      const token = decodeFunctionResult({ abi: MINTER, functionName: "monkey", data: await this.call(minter, data) });
      if (token === NO_TOKEN) return null;
      this.token = token;
    }
    return this.token;
  }

  /**
   * Reads one value after another, so a wallet over WalletConnect is asked once at a time; refused
   * on another chain. The vault's record (what it has paid and its checkpoint) needs only the
   * vault, so a build that names no staking contract still reads it.
   */
  async position(): Promise<StakingPosition> {
    const current = Number(await withinMs(this.provider, { method: "eth_chainId" }, WALLET_READ_MS));
    if (current !== this.chain.chainId) throw new Error(`your wallet is connected to chain ${current}, not chain ${this.chain.chainId}`);
    const owner = hexOf(this.address);
    const paid = decodeFunctionResult({ abi: VAULT, functionName: "distributionsClaimed", data: await this.call(this.chain.vault, encodeFunctionData({ abi: VAULT, functionName: "distributionsClaimed", args: [owner] })) });
    const latestSeq = decodeFunctionResult({ abi: VAULT, functionName: "latestSeq", data: await this.call(this.chain.vault, encodeFunctionData({ abi: VAULT, functionName: "latestSeq" })) });
    const staking = this.stakingAddress();
    let staked = 0n;
    let unstaking: StakingPosition["unstaking"] = null;
    if (staking !== null) {
      staked = decodeFunctionResult({ abi: STAKING, functionName: "stakes", data: await this.call(staking, encodeFunctionData({ abi: STAKING, functionName: "stakes", args: [owner] })) });
      const [amount, claimableAt] = decodeFunctionResult({ abi: STAKING, functionName: "unstakes", data: await this.call(staking, encodeFunctionData({ abi: STAKING, functionName: "unstakes", args: [owner] })) });
      unstaking = amount > 0n ? { amount, claimableAtMs: Number(claimableAt) * 1000 } : null;
    }
    const token = await this.tokenAddress();
    const balance = token === null ? 0n : decodeFunctionResult({ abi: ERC20, functionName: "balanceOf", data: await this.call(token, encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [owner] })) });
    return { stakingEnabled: staking !== null, staked, unstaking, balance, distributionsClaimed: paid, latestSeq: Number(latestSeq) };
  }

  /**
   * The stake, the delegated stake and each delegation, one call after another at the latest block,
   * as every wallet answers them (a WalletConnect session allows no block number read). They are one
   * moment's when the stake and the delegated stake read the same before and after the list, which
   * the contract keeps adding up to the delegated stake within the stake; a chain that moved between
   * reads is read again, twice at most. Refused on another chain, before and after; null for a build
   * that names no staking contract.
   * Error cases:
   * - the wallet is on another chain, or moves to one, or a read fails
   * - the figures do not hold together, or the chain kept moving through every attempt
   */
  async delegations(): Promise<StakeDelegations | null> {
    const staking = this.stakingAddress();
    if (staking === null) return null;
    const onChain = async () => {
      const current = Number(await withinMs(this.provider, { method: "eth_chainId" }, WALLET_READ_MS));
      if (current !== this.chain.chainId) throw new Error(`your wallet is connected to chain ${current}, not chain ${this.chain.chainId}`);
    };
    const owner = hexOf(this.address);
    const stakes = async () => decodeFunctionResult({ abi: STAKING, functionName: "stakes", data: await this.call(staking, encodeFunctionData({ abi: STAKING, functionName: "stakes", args: [owner] })) });
    const delegatedStake = async () => decodeFunctionResult({ abi: STAKING, functionName: "delegatedStake", data: await this.call(staking, encodeFunctionData({ abi: STAKING, functionName: "delegatedStake", args: [owner] })) });
    await onChain();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const staked = await stakes();
      const delegated = await delegatedStake();
      const held = decodeFunctionResult({ abi: STAKING, functionName: "delegationsOf", data: await this.call(staking, encodeFunctionData({ abi: STAKING, functionName: "delegationsOf", args: [owner] })) });
      if ((await stakes()) !== staked || (await delegatedStake()) !== delegated) continue;
      const delegations = held.map((delegation) => ({ candidate: delegation.candidate.toLowerCase(), amount: delegation.amount }));
      if (delegations.reduce((sum, delegation) => sum + delegation.amount, 0n) !== delegated || delegated > staked) throw new Error("Your delegations recorded on chain do not add up to your delegated stake.");
      await onChain();
      return { staked, delegated, delegations };
    }
    throw new Error("Your stake changed several times while it was being loaded.");
  }

  async stake(amount: bigint, progress: Progress = () => undefined): Promise<string> {
    if (amount <= 0n) throw new Error("The amount must be greater than zero.");
    const staking = this.staking();
    await this.transport.ensureChain();
    const owner = hexOf(this.address);
    const spender = hexOf(staking);
    const token = await this.tokenAddress();
    if (token === null) throw new Error("The MONKEY token is not yet available.");
    const balance = decodeFunctionResult({ abi: ERC20, functionName: "balanceOf", data: await this.call(token, encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [owner] })) });
    if (balance < amount) throw new Error("Your wallet holds less MONKEY than the amount entered.");
    const allowance = decodeFunctionResult({ abi: ERC20, functionName: "allowance", data: await this.call(token, encodeFunctionData({ abi: ERC20, functionName: "allowance", args: [owner, spender] })) });
    if (allowance < amount) await this.transport.send(token, encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender, amount] }), "approve the staking contract", progress);
    return this.transport.send(staking, encodeFunctionData({ abi: STAKING, functionName: "stake", args: [amount] }), "stake MONKEY", progress);
  }

  async startUnstake(amount: bigint, progress: Progress = () => undefined): Promise<string> {
    if (amount <= 0n) throw new Error("The amount must be greater than zero.");
    return this.transport.send(this.staking(), encodeFunctionData({ abi: STAKING, functionName: "startUnstake", args: [amount] }), "start the unstake", progress);
  }

  async completeUnstake(progress: Progress = () => undefined): Promise<string> {
    return this.transport.send(this.staking(), encodeFunctionData({ abi: STAKING, functionName: "completeUnstake" }), "complete the unstake", progress);
  }

  async delegate(candidate: string, amount: bigint, progress: Progress = () => undefined): Promise<string> {
    if (amount <= 0n) throw new Error("The amount must be greater than zero.");
    return this.transport.send(this.staking(), encodeFunctionData({ abi: STAKING, functionName: "delegate", args: [hexOf(candidate), amount] }), "delegate your stake", progress);
  }

  async undelegate(candidate: string, amount: bigint, progress: Progress = () => undefined): Promise<string> {
    if (amount <= 0n) throw new Error("The amount must be greater than zero.");
    return this.transport.send(this.staking(), encodeFunctionData({ abi: STAKING, functionName: "undelegate", args: [hexOf(candidate), amount] }), "take back your delegation", progress);
  }

  async redelegate(from: string, to: string, amount: bigint, progress: Progress = () => undefined): Promise<string> {
    if (amount <= 0n) throw new Error("The amount must be greater than zero.");
    if (from.toLowerCase() === to.toLowerCase()) throw new Error("A delegation cannot be moved to the candidate it is already delegated to.");
    return this.transport.send(this.staking(), encodeFunctionData({ abi: STAKING, functionName: "redelegate", args: [hexOf(from), hexOf(to), amount] }), "move your delegation", progress);
  }

  /** Claims at the checkpoint the proof's `seq` names. The proof names this account: the node signed it for the account's own route. */
  async claimDistribution(proof: DistributionProof, progress: Progress = () => undefined): Promise<string> {
    if (proof.account.toLowerCase() !== this.address.toLowerCase()) throw new Error("This distribution belongs to another account, so it cannot be claimed from this wallet.");
    // `BigInt` throws on a malformed string; the enclave signed this shape for the account's route.
    const entitled = BigInt(proof.entitled);
    if (entitled <= 0n) throw new Error("There is no distribution to claim.");
    const data = encodeFunctionData({ abi: VAULT, functionName: "claimDistribution", args: [hexOf(this.address), entitled, BigInt(proof.seq), proof.siblings.map(hexOf)] });
    return this.transport.claim(this.chain.vault, data, "claim your USDC distribution", progress).catch((error: unknown) => {
      throw claimFailure(error);
    });
  }
}
