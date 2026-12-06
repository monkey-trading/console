/** The mock build's operator and test controls: nothing the real node exposes to a client. */

import { fixedFromInt, type Fixed } from "../fixed";
import type { EngineEvent, MarketId } from "../engine/types";
import type { AttestationMode, MockEngineClient } from "./client";
import type { DistributionProof } from "../engine/stats-types";
import type { DeploymentReads } from "../engine/registry";
import type { StakeDelegations, StakingPosition } from "../engine/staking";
import { delegatedOf } from "../staking/delegations";
import { forgetBinaryHoldings } from "./binaries";
import { chainDeposit, payQueue } from "./funds";
import { claimDistribution, completeUnstake, distributionProof, stake, startUnstake, walletBalance } from "./monkey";
import { delegationsOf, mockChainReads, moveDelegation, reduceForUnstake } from "./operators";
import { noticeProblem } from "./notice-text";
import { MAX_STRESS, type Region } from "./state";

/** What each mock wallet starts with on the simulated chain. */
const MOCK_WALLET_USDC: Fixed = fixedFromInt(50_000);

/** Lets the mock be pushed into each state the screens must handle. */
export class MockControls {
  private readonly held = new Map<string, Fixed>();

  constructor(private readonly client: MockEngineClient) {}

  /** The simulated vote contract, which the mock wallet reads and votes on. */
  get governance(): MockEngineClient["state"]["governance"] {
    return this.client.state.governance;
  }

  /** A yes vote on proposal `id` by `address`, at the mock's clock. */
  castVote(id: number, address: string): void {
    this.client.state.governance.castVote(id, address, this.client.state.now);
  }

  /** The simulated vault's exit: what its wallet side and these controls act on. */
  get exit(): MockEngineClient["vaultExit"] {
    return this.client.vaultExit;
  }

  /** Publishes `text` as the notice, replacing any in force; returns why the node would refuse it, or null once published. */
  publishNotice(text: string): string | null {
    const problem = noticeProblem(text);
    if (problem === null) this.client.setNotice(text);
    return problem;
  }

  /** Clears the notice. */
  clearNotice(): void {
    this.client.setNotice(null);
  }

  setRegion(region: Region): void {
    this.client.state.region = region;
  }

  get attestationMode(): AttestationMode {
    return this.client.attestationMode;
  }

  setAttestationMode(mode: AttestationMode): void {
    this.client.attestationMode = mode;
  }

  /** Raises one market's stress floor (or every market's when `market` is null). */
  setStressFloor(market: MarketId | null, level: number): void {
    const floor = Math.min(Math.max(Math.trunc(level), 0), MAX_STRESS);
    for (const [id, runtime] of this.client.state.markets) if (market === null || id === market) runtime.floor = floor;
  }

  /** Halts or resumes a market on top of its schedule. */
  setHalted(market: MarketId, halted: boolean): void {
    const runtime = this.client.state.markets.get(market);
    if (runtime) runtime.halted = halted;
  }

  /** Moves a market's index by `bps` at the next step. */
  shock(market: MarketId, bps: number): void {
    const runtime = this.client.state.markets.get(market);
    if (runtime) runtime.shockBps += bps;
  }

  /** Gives the vault liquidity, paying the queue from its head. */
  addLiquidity(amount: Fixed): EngineEvent[] {
    const events = payQueue(this.client.state, amount);
    this.client.state.emit({ type: "tick" }, events);
    return events;
  }

  /** Removes an account from the node: its balance, positions, orders, bets, queue entries and history, as if it had never existed. */
  resetAccount(address: string): void {
    const { state } = this.client;
    const key = address.toLowerCase();
    // A reset account takes its sub-accounts with it.
    for (const owned of state.subAccounts.of(key)) this.resetAccount(owned.account);
    state.subAccounts.forget(key);
    const keys = state.sessionKeys.get(key);
    if (keys) for (const sessionKey of keys.keys()) state.sessionKeyNonces.delete(sessionKey);
    state.accounts.delete(key);
    state.credited.delete(key);
    state.history.delete(key);
    state.sessionKeys.delete(key);
    state.entitledMonkey.delete(key);
    state.claimedMonkey.delete(key);
    state.monkey.forget(key);
    state.operators.delegations.delete(key);
    state.emission.results.delete(key);
    for (let i = state.queue.length - 1; i >= 0; i--) if (state.queue[i]?.account === key) state.queue.splice(i, 1);
    state.notes.holdings.delete(key);
    forgetBinaryHoldings(state, key);
    for (let i = state.notes.queue.length - 1; i >= 0; i--) if (state.notes.queue[i]?.account === key) state.notes.queue.splice(i, 1);
  }

  /** Stands in for the minter's `claimEmissions`, as the real wallet sends: records what the simulated minter minted. */
  claimEmissions(address: string, entitled: bigint): void {
    const { state } = this.client;
    const key = address.toLowerCase();
    const claimed = state.claimedMonkey.get(key) ?? 0n;
    if (entitled <= claimed) throw new Error("In the demo, this account has already claimed at least that much MONKEY.");
    state.claimedMonkey.set(key, entitled);
  }

  /** What the simulated minter has minted to `address` against its entitlement. */
  monkeyClaimed(address: string): bigint {
    return this.client.state.claimedMonkey.get(address.toLowerCase()) ?? 0n;
  }

  /** The simulated vault's latest posted checkpoint seq, which the mock's entitlement proofs are taken against. */
  postedSeq(): number {
    return this.client.state.postedSeq;
  }

  /** What the simulated staking contract and vault hold for `address`: the reads a wallet makes on chain. */
  stakingPosition(address: string): StakingPosition {
    const { state } = this.client;
    const key = address.toLowerCase();
    const pending = state.monkey.unstaking.get(key);
    return {
      stakingEnabled: true,
      staked: state.monkey.staked.get(key) ?? 0n,
      unstaking: pending === undefined ? null : { amount: pending.amount, claimableAtMs: pending.claimableAt },
      balance: walletBalance(state, key),
      distributionsClaimed: state.monkey.distClaimed.get(key) ?? 0n,
      latestSeq: state.postedSeq,
    };
  }

  /** What the simulated staking contract holds of `address`'s stake and delegations. */
  stakeDelegations(address: string): StakeDelegations {
    const { state } = this.client;
    const delegations = delegationsOf(state, address);
    return { staked: state.monkey.staked.get(address.toLowerCase()) ?? 0n, delegated: delegatedOf(delegations), delegations };
  }

  /** Stands in for the staking contract's `delegate`, `undelegate` and `redelegate`: null names the undelegated stake. */
  moveDelegation(address: string, from: string | null, to: string | null, amount: bigint): void {
    moveDelegation(this.client.state, address, from, to, amount);
  }

  /** The reads a wallet makes of the simulated vault and operator registry. */
  chainReads(): DeploymentReads {
    return mockChainReads(this.client.state);
  }

  /** Stand in for the staking contract's `stake`, `startUnstake` and `completeUnstake`, and the vault's `claimDistribution`, as the real wallet sends them. */
  stake(address: string, amount: bigint): void {
    stake(this.client.state, address, amount);
  }

  /** Takes the undelegated stake first, then the delegations in proportion, as `Staking.startUnstake` does. */
  startUnstake(address: string, amount: bigint): void {
    reduceForUnstake(this.client.state, address, amount);
    startUnstake(this.client.state, address, amount);
  }

  completeUnstake(address: string): void {
    completeUnstake(this.client.state, address);
  }

  claimDistribution(address: string, proof: DistributionProof): void {
    // The simulated vault, like the real one, takes a proof at any checkpoint it has reached; a distribution only grows, so none names more than its newest does.
    const held = distributionProof(this.client.state, address);
    if (proof.seq > held.seq || BigInt(proof.entitled) > BigInt(held.entitled)) throw new Error("In the demo, the vault has no matching record for this account.");
    claimDistribution(this.client.state, address, BigInt(proof.entitled));
  }

  /** The USDC a mock wallet holds: a fixed starting sum, less what it has deposited. */
  walletUsdc(address: string): Fixed {
    return this.held.get(address.toLowerCase()) ?? MOCK_WALLET_USDC;
  }

  /** Stands in for a transaction to the vault, as the real wallet sends; see `chainDeposit`. */
  deposit(address: string, amount: Fixed): void {
    chainDeposit(this.client.state, address, amount);
  }

  /** A deposit the mock wallet itself sends: the wallet pays it out of what it holds, as the real one does. */
  walletDeposit(address: string, amount: Fixed): void {
    const held = this.walletUsdc(address);
    if (amount > held) throw new Error("Your wallet holds less USDC than the amount entered.");
    this.deposit(address, amount);
    this.held.set(address.toLowerCase(), held - amount);
  }
}

/** Requests ahead of the user's in the withdrawal queue, so a new request starts behind others. */
export const SEEDED_QUEUE = [
  { account: "0x1111111111111111111111111111111111111111", amount: fixedFromInt(40_000) },
  { account: "0x2222222222222222222222222222222222222222", amount: fixedFromInt(120_000) },
  { account: "0x3333333333333333333333333333333333333333", amount: fixedFromInt(65_000) },
] as const;
