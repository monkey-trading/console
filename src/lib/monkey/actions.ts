/**
 * The MONKEY and Staking pages' transactions: staking, starting and completing an unstake, delegating,
 * moving and taking back amounts of stake, claiming a USDC distribution, and a member's vote. Each goes through the connected wallet, shows the wallet prompt while it waits,
 * says on its panel why nothing was sent or what failed, and reads the wallet and the node again so
 * the figures follow it.
 */

import type { StakingWallet } from "../engine/staking";
import type { Progress, Wallet } from "../engine/wallet";
import { monkeyExact } from "./figures";
import { abandoned, errorText, notBusy, prompting, usableWallet } from "../store/signing";
import { checkpointOf, claimProof, heldProof, NO_HOLDS, type ClaimHolds } from "../engine/claim-standing";
import type { DistributionProof } from "../engine/stats-types";
import { claimEmissions, dailyLimit, emissionsPosition, inReview, releaseRefused, WAITING_ON_VAULT, type EmissionsPosition } from "../store/emissions";
import { Refusal } from "../engine/claim-refusal";
import type { ConsoleStore } from "../store/store";
import type { NoticeSurface } from "../store/state";
import type { DelegationReads } from "../staking/delegation-reads";
import type { MemberVoteReads } from "../staking/member-vote-reads";
import type { OperatorReads } from "./operators";
import type { MonkeyPanel } from "./panel";

/** How many rounds a claim re-reads the vault and the node's proof before it keeps the waiting state, for a node that does not say whether its proof is claimable; as the MONKEY claim does. */
const CLAIM_ATTEMPTS = 3;

/**
 * Runs one wallet transaction for the panel on `surface`. `step` returns true when the transaction was
 * sent, or false when it has already said why nothing was. `onLanded` runs the moment a transaction
 * has landed, before the wallet and the node are read again. `movesDelegations` is false for a transaction
 * that changes no delegation, such as a vote, after which the delegations are not read again.
 * `onQueued` runs when the wallet's queue has accepted the transaction, not for a request it
 * refuses. Resolves true once one landed.
 */
async function run(panel: MonkeyPanel, surface: NoticeSurface, action: string, step: (wallet: Wallet, staking: StakingWallet, progress: Progress) => Promise<boolean>, movesStake = false, onLanded?: () => void, movesDelegations = true, onQueued?: () => void): Promise<boolean> {
  const { store } = panel;
  store.clearNotice(surface);
  const wallet = store.liveWallet;
  if (wallet === null) {
    store.notify(surface, "Connect a wallet to continue.");
    return false;
  }
  const staking = wallet.staking;
  if (wallet.readOnly === true || staking === undefined) {
    store.notify(surface, "This wallet cannot send transactions.");
    return false;
  }
  if (store.getSnapshot().busy) return false;
  let landed = false;
  // The task waits its turn behind the page's wallet reads; busy and the wallet prompt belong to it
  // only once it starts, so a wallet that is slow to answer a read does not lock the console.
  const ran = await panel.exclusive(async () => {
    if (store.liveWallet !== wallet) {
      store.notify(surface, "Your connected wallet changed, so the request was not sent.", "info");
      return;
    }
    // Another page's request may have started while this one waited: sending beside it would overwrite its prompt.
    if (store.getSnapshot().busy) {
      store.notify(surface, "Another request is already in progress, so this request was not sent.", "info");
      return;
    }
    store.patch({ busy: true });
    try {
      if (await prompting(store, wallet, surface, `Confirm the request in your wallet to ${action}.`, (progress) => step(wallet, staking, progress))) {
        landed = true;
        onLanded?.();
      }
    } catch (error) {
      if (!abandoned(store, wallet, error)) store.notify(surface, errorText(error));
    } finally {
      notBusy(store, wallet);
    }
  }, onQueued);
  if (ran === null) {
    store.notify(surface, "Your wallet is still handling an earlier request, so this request was not sent.", "info");
    return false;
  }
  // The chain moved, or the node's proof did: read both again on the page that is open now, which
  // may not be the one the transaction started on. Every staking transaction moves the delegations' figures too.
  const delegations = landed && movesDelegations ? store.monkeySession.delegations?.settleAfter() : undefined;
  const open = store.monkeySession.panel;
  if (open !== null) {
    // The node's total follows the chain a little later than the wallet's read does.
    if (landed && movesStake) open.holdShare();
    // The forms stay shut until the re-reads have finished: the balance and the delegations they check against are the old ones until then.
    const reread = Promise.all([open.refreshWallet(true), delegations]);
    await (landed ? open.settle(reread) : reread);
    void open.refreshNode();
  } else {
    await delegations;
  }
  return landed;
}

/** Stakes `amount` MONKEY base units, approving the staking contract first if needed. */
export function stakeMonkey(panel: MonkeyPanel, amount: bigint, onLanded?: () => void): Promise<boolean> {
  return run(panel, "stake", `stake ${monkeyExact(amount)}`, async (_wallet, staking, progress) => {
    await staking.stake(amount, progress);
    return true;
  }, true, onLanded);
}

/** Starts unstaking `amount`; it can be completed, and then returns to the wallet, once the cooldown has passed. */
export function startUnstake(panel: MonkeyPanel, amount: bigint, onLanded?: () => void): Promise<boolean> {
  return run(panel, "stake", `unstake ${monkeyExact(amount)}`, async (_wallet, staking, progress) => {
    await staking.startUnstake(amount, progress);
    return true;
  }, false, onLanded);
}

export function completeUnstake(panel: MonkeyPanel): Promise<boolean> {
  return run(panel, "stake", "complete the unstake", async (_wallet, staking, progress) => {
    await staking.completeUnstake(progress);
    return true;
  }, true);
}

/** A change to the account's delegations (monkey-trading/engine#586); each `label` is how the page names that candidate. */
export type DelegationChange =
  | { kind: "delegate"; to: string; toLabel: string; amount: bigint }
  | { kind: "undelegate"; from: string; fromLabel: string; amount: bigint }
  | { kind: "redelegate"; from: string; fromLabel: string; to: string; toLabel: string; amount: bigint };

/** What the wallet prompt says a change does. */
export function changeText(change: DelegationChange): string {
  const amount = monkeyExact(change.amount);
  switch (change.kind) {
    case "delegate": return `delegate ${amount} to ${change.toLabel}`;
    case "undelegate": return `take back ${amount} from ${change.fromLabel}`;
    case "redelegate": return `move ${amount} from ${change.fromLabel} to ${change.toLabel}`;
    default: {
      const never: never = change;
      throw new Error(`Unknown delegation change ${String(never)}.`);
    }
  }
}

/**
 * Sends `change` through the wallet, then reads the account's delegations and the operator list
 * again. It needs nothing from the node, so it goes while the node is down or unverified, which
 * keeps a staker able to vote away from it.
 */
export async function changeDelegation(panel: MonkeyPanel, operators: OperatorReads, delegations: DelegationReads, change: DelegationChange, onLanded?: () => void): Promise<boolean> {
  const landed = await run(panel, "operator", changeText(change), async (_wallet, staking, progress) => {
    if (change.kind === "delegate") await staking.delegate(change.to, change.amount, progress);
    else if (change.kind === "undelegate") await staking.undelegate(change.from, change.amount, progress);
    else await staking.redelegate(change.from, change.to, change.amount, progress);
    return true;
  }, false, onLanded);
  // The list is the node's, which may be down: the change's outcome waits on the chain's read alone, which `run` makes for the page's own reader.
  void operators.refresh();
  if (panel.store.monkeySession.delegations !== delegations) await delegations.refresh();
  return landed;
}

/**
 * Votes yes on proposal `id` of the vote contract `vote` with the account's weight in the set it
 * opened under (`ParameterVote.vote`), then reads the account's votes and the node's tally again.
 * The contract's address is the node's word, so like a claim built from the node's proof it waits on
 * a verdict that may sign: one the vault's release has bound to the node's config. The vote shows,
 * and `onLanded` runs, the moment it lands; the node's tally counts it from the next final block it reads.
 * The `governance` notice speaks for the vote the wallet's queue accepted, so a press the queue
 * refuses leaves it where it is.
 */
export async function castVote(panel: MonkeyPanel, operators: OperatorReads, votes: MemberVoteReads, vote: string, id: number, onLanded?: () => void): Promise<boolean> {
  let queued = false;
  const landed = await run(panel, "governance", `vote yes on proposal ${id}`, async (wallet, _staking, progress) => {
    if (wallet.governance === undefined) {
      panel.store.notify("governance", "This wallet cannot send transactions.");
      return false;
    }
    if (usableWallet(panel.store, "vote", "governance") === null) return false;
    await wallet.governance.vote(vote, id, progress);
    votes.votedLanded(vote, id, wallet.address);
    return true;
  }, false, onLanded, false, () => {
    queued = true;
    votes.voting(id);
  });
  // A press the wallet refused before its queue, or that no vote is queued for, still needs a place for its words.
  if (!queued) votes.refused(id);
  votes.finished(id);
  void operators.refresh();
  void votes.refresh();
  return landed;
}

/**
 * Claims the account's USDC distribution. The vault checks a proof against the root it keeps for
 * the proof's seq, and the node's answer says whether that checkpoint is one the vault accepted
 * (`claimable`), so the claim is sent on the node's current word and what the vault has paid, both
 * read again, never on the wallet's read of the vault's latest seq running behind. A node without
 * the field is compared with that seq, bounded rounds. Later checkpoints do not undo a claim. It is
 * built from the node's proof, so unlike a stake or a delegation it waits on a verdict that may sign.
 */
export function claimDistribution(panel: MonkeyPanel): Promise<boolean> {
  const { store } = panel;
  return run(panel, "distribution", "claim your USDC distribution", async (wallet, staking, progress) => {
    const address = wallet.address;
    for (let attempt = 1; ; attempt += 1) {
      const position = await staking.position();
      const proof = await store.deps.client.stats.distributions(address);
      // Another wallet may have been connected while the reads ran: this one's claim is not sent.
      if (store.liveWallet !== wallet) {
        store.notify("distribution", "Your connected wallet changed, so the request was not sent.", "info");
        return false;
      }
      if (proof === null) {
        store.notify("distribution", "There is currently no distribution to claim for this account.", "info");
        return false;
      }
      distributionLanded(store, proof, position.distributionsClaimed);
      const nowSeconds = Math.floor(store.getSnapshot().now / 1000);
      const holds = store.getSnapshot().claimHolds;
      // A claim the vault refused for its daily limit waits, with its proof, until that proof's snapshot is a day old: a later proof can be as young.
      const limited = limitedUntil(holds, nowSeconds);
      if (limited !== null) {
        store.notify("distribution", dailyLimit(limited), "info");
        return false;
      }
      // The node's proof once the vault pays it, else the one held from an earlier snapshot, which pays sooner.
      const sent = claimProof(proof, holds.distribution, position.distributionsClaimed, nowSeconds, limitNames(holds));
      const standing = checkpointOf(sent, position.latestSeq, nowSeconds);
      if (standing === "review") {
        store.notify("distribution", inReview(sent.payable_from), "info");
        return false;
      }
      if (standing === "posted") {
        const due = BigInt(sent.entitled) - position.distributionsClaimed;
        if (due <= 0n) return false; // the panel already says all of it is claimed
        // Checked last: the verdict may have ended while the reads above waited on the wallet.
        if (usableWallet(store, "claim the USDC distribution", "distribution") === null) return false;
        try {
          await staking.claimDistribution(sent, progress);
        } catch (error) {
          // The vault pays the same proof once its checkpoint is a day old, whatever the limit, so it is held for then.
          if (error instanceof Refusal && error.reason === "YoungCheckpointCapReached" && typeof error.at === "number" && store.liveWallet === wallet) {
            store.patch({ claimHolds: { ...store.getSnapshot().claimHolds, distribution: sent, limit: { seq: sent.seq, until: error.at } } });
          } else releaseRefused(store, wallet, "distribution", error);
          throw error;
        }
        return true;
      }
      if (proof.claimable !== undefined || attempt >= CLAIM_ATTEMPTS) {
        store.notify("distribution", WAITING_ON_VAULT, "info");
        return false;
      }
    }
  });
}

/** The distribution proof the node answered with, into the proof the claim holds (`heldProof`), against what the vault has paid, `claimed`, unknown while null. */
export function distributionLanded(store: ConsoleStore, proof: DistributionProof, claimed: bigint | null): void {
  const holds = store.getSnapshot().claimHolds;
  const distribution = heldProof(holds.distribution, proof, claimed);
  if (distribution !== holds.distribution) store.patch({ claimHolds: { ...holds, distribution, limit: holds.limit?.seq === distribution?.seq ? holds.limit : null } });
}

/** Whether the vault's daily limit named the held distribution proof, which it pays once that snapshot is a day old while a younger proof still counts against the limit. */
const limitNames = (holds: ClaimHolds): boolean => holds.limit !== null && holds.distribution?.seq === holds.limit.seq;

/** Until when, in Unix seconds, the vault's daily limit holds the distribution claim it refused, at node time `nowSeconds`; null when it does not. */
function limitedUntil(holds: ClaimHolds, nowSeconds: number): number | null {
  return limitNames(holds) && holds.limit !== null && nowSeconds < holds.limit.until ? holds.limit.until : null;
}

/**
 * What a USDC distribution claim stands at, from the node's proof, the proof the claim holds and the vault's record; the MONKEY claim's
 * states apply unchanged, and a claim the vault refused for its daily limit offers nothing until `limitedUntil`.
 */
export function distributionPosition(proof: DistributionProof | null, position: { distributionsClaimed: bigint; latestSeq: number } | null, nowSeconds: number, holds: ClaimHolds = NO_HOLDS): EmissionsPosition & { limitedUntil: number | null } {
  const vault = position === null ? null : { claimed: position.distributionsClaimed, latestSeq: position.latestSeq };
  const standing = emissionsPosition(proof, vault, nowSeconds, holds.distribution, limitNames(holds));
  const limited = proof === null || holds.distribution?.account.toLowerCase() !== proof.account.toLowerCase() ? null : limitedUntil(holds, nowSeconds);
  return limited === null ? { ...standing, limitedUntil: null } : { ...standing, claimable: 0n, review: [], limitedUntil: limited };
}

/**
 * Claims the account's MONKEY emissions through the same queue as the page's other wallet work:
 * for the wallet clicked on, sending nothing if it is no longer the connected one or another
 * request has started, and once it has finished the page that is open then reads again.
 */
export async function claimMonkeyEmissions(panel: MonkeyPanel): Promise<void> {
  const { store } = panel;
  const wallet = store.liveWallet;
  store.clearNotice("emissions");
  const ran = await panel.exclusive(async () => {
    if (store.liveWallet !== wallet) store.notify("emissions", "Your connected wallet changed, so the request was not sent.", "info");
    else if (store.getSnapshot().busy) store.notify("emissions", "Another request is already in progress, so this request was not sent.", "info");
    else {
      await claimEmissions(store);
    }
  });
  if (ran === null) store.notify("emissions", "Your wallet is still handling an earlier request, so this request was not sent.", "info");
  await store.monkeySession.panel?.refreshWallet(true);
}
