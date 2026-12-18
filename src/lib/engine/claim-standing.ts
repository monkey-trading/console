/**
 * What a claim answer (a MONKEY entitlement or a USDC distribution proof) says an account has
 * earned. The proof names the checkpoint the vault can check, which can be older than the node's
 * newest, so the earned figure comes from `newest_entitled`, and a node that predates the field
 * gives only the proof's own `entitled`.
 */

import type { ClaimStanding, EntitlementProof } from "./emissions";
import type { DistributionProof } from "./stats-types";

/** The parts of an answer the figures below read. */
interface ClaimAnswer extends ClaimStanding {
  account: string;
  entitled: string;
}

const DECIMAL = /^\d+$/;

/** The account's cumulative amount at the node's newest checkpoint: `newest_entitled`, never below the proof's `entitled`, and that alone from a node without the field. */
export function accruedOf(answer: ClaimAnswer): bigint {
  const proven = BigInt(answer.entitled);
  const newest = answer.newest_entitled !== undefined && DECIMAL.test(answer.newest_entitled) ? BigInt(answer.newest_entitled) : 0n;
  return newest > proven ? newest : proven;
}

/**
 * `next`, with the earned figure of the answer already held for the same account carried over when
 * it is higher: a later answer may name an older checkpoint, and what the account has earned does
 * not fall with it. Its proof fields are `next`'s own.
 */
export function carryAccrued<T extends ClaimAnswer>(held: ClaimAnswer | null | undefined, next: T): T {
  if (held === null || held === undefined || held.account.toLowerCase() !== next.account.toLowerCase()) return next;
  const before = accruedOf(held);
  return before > accruedOf(next) ? { ...next, newest_entitled: before.toString() } : next;
}

/**
 * Where the vault stands against a proof: `unknown` while nothing can say, `waiting` until the vault records the proof's checkpoint,
 * `review` while it has but the checkpoint's review period has not passed (monkey-trading/engine#1688), `posted` once a claim can land.
 */
export type Checkpoint = "unknown" | "waiting" | "review" | "posted";

/**
 * Whether a claim with `proof` can land at `nowSeconds`, the node's clock. The node's `claimable` decides it, since it states
 * whether the proof is against a checkpoint the vault accepted and a later checkpoint never
 * unsettles that, and its `payable_from` when the vault pays against that checkpoint, `null` while the node cannot read it. A node that
 * predates the fields gives no answer, and then the proof's `seq` is compared with the vault's latest posted one, `null` while that is unread.
 */
export function checkpointOf(proof: ClaimStanding & { seq: number }, vaultLatestSeq: number | null, nowSeconds: number): Checkpoint {
  if (proof.claimable !== undefined) {
    if (!proof.claimable) return "waiting";
    return proof.payable_from === null || (typeof proof.payable_from === "number" && nowSeconds < proof.payable_from) ? "review" : "posted";
  }
  if (vaultLatestSeq === null) return "unknown";
  return proof.seq <= vaultLatestSeq ? "posted" : "waiting";
}

/** A claim the vault refused for its daily limit on payments against snapshots less than a day old: its proof's checkpoint, and when that is a day old (Unix seconds). */
export interface ClaimLimit {
  seq: number;
  until: number;
}

/**
 * The proofs the connected account's claims hold (monkey-trading/console#637). The node answers with a proof at each snapshot the vault
 * accepts, and while snapshots post more often than the vault's review period lasts, its newest proof is always under review; the vault
 * pays a proof at any snapshot of its signing key, so the earliest proof that still pays more than the account has claimed is held.
 */
export interface ClaimHolds {
  emissions: EntitlementProof | null;
  distribution: DistributionProof | null;
  /** The distribution claim the vault refused for its daily limit, whose proof is the one held. */
  limit: ClaimLimit | null;
}

export const NO_HOLDS: ClaimHolds = { emissions: null, distribution: null, limit: null };

type Held = ClaimAnswer & { seq: number };

/** Whether `held` is a proof of `account` that still pays more than `claimed`, unknown while null. */
function owed(held: Held | null, account: string, claimed: bigint | null): held is Held {
  return held !== null && held.account.toLowerCase() === account.toLowerCase() && (claimed === null || BigInt(held.entitled) > claimed);
}

/**
 * The proof to hold once the node has answered with `answer`: the one held while it is at an earlier snapshot and pays more than
 * `claimed`, else `answer` once the vault has accepted its snapshot. An answer at a snapshot the vault has not accepted, as while a node
 * starts, keeps the hold; a proof the vault no longer takes, as under a new signing key, is dropped by the claim it fails. A held proof
 * whose time the node could not read takes the later answer's: the vault's review period is the same length for every snapshot, so the
 * earlier one's ends first.
 */
export function heldProof<T extends Held>(held: T | null, answer: T, claimed: bigint | null): T | null {
  const kept = owed(held, answer.account, claimed);
  if (answer.claimable !== true) return kept ? held : null;
  if (!kept || held.seq >= answer.seq) return answer;
  return held.payable_from === null && typeof answer.payable_from === "number" ? { ...held, payable_from: answer.payable_from } : held;
}

/**
 * The proof a claim offers and sends at `nowSeconds`: the node's `latest` once the vault pays it, since it proves the most, else a `held`
 * one that pays sooner; the `held` one whenever `keepHeld`, as for a proof the vault's daily limit named, which it pays once that
 * snapshot is a day old while a younger proof still counts against the limit.
 */
export function claimProof<T extends Held>(latest: T, held: T | null, claimed: bigint | null, nowSeconds: number, keepHeld = false): T {
  return owed(held, latest.account, claimed) && held.seq < latest.seq && (keepHeld || checkpointOf(latest, null, nowSeconds) !== "posted") ? held : latest;
}

/** The holds `carried` from the node the session moved away from, under those the next node's answers gave, `current`: the earlier proof of each stays held. */
export function mergeHolds(carried: ClaimHolds, current: ClaimHolds): ClaimHolds {
  const emissions = current.emissions === null ? carried.emissions : heldProof(carried.emissions, current.emissions, null);
  const distribution = current.distribution === null ? carried.distribution : heldProof(carried.distribution, current.distribution, null);
  const limit = [current.limit, carried.limit].find((held) => held !== null && held.seq === distribution?.seq) ?? null;
  return { emissions, distribution, limit };
}
