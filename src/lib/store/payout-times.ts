/**
 * When the vault pays each signed withdrawal (monkey-trading/console#637): the times the node's list of unpaid approvals names for the
 * checkpoint each authorization proves against, and what the vault's refusal for its review period or its daily limit says.
 */

import { Refusal } from "../engine/claim-refusal";
import type { PayoutEntry, SignedWithdrawal } from "../engine/types";
import type { Payout, PayoutStatus } from "./payouts";
import type { ConsoleStore } from "./store";

/**
 * When the vault pays a payout's authorization (monkey-trading/console#637): the times the node's list of unpaid approvals gives for the
 * checkpoint the authorization proves against, or the vault's refusal names.
 */
export interface PayoutTimes {
  /** The authorization's checkpoint, which the times are of. */
  checkpointSeq: number;
  /** When the checkpoint's review period ends, in Unix seconds, from which the vault pays; null while the node has not yet read it. */
  payableFrom: number | null;
  /** When the checkpoint is a day old, in Unix seconds, until which the payment counts against the vault's daily limit; null when unknown. */
  uncappedFrom: number | null;
  /** Whether the vault refused the payment for its daily limit, so it waits until `uncappedFrom`. */
  capped?: true;
}

/**
 * Whether the vault pays `signed`, unexpired and claimable, only later at node time `nowSeconds`: until the review period of the
 * snapshot it proves against has passed, or, after the vault refused it for its daily limit on payments against snapshots less than a day old, until
 * that snapshot is a day old. The times are of the checkpoint the node's list named them for, so a later authorization proving against
 * another waits for the list to name its own, unless the node's list is `named` false, from a node that names none; null when it is payable now.
 */
export function pendingOf(times: PayoutTimes | undefined, signed: SignedWithdrawal, nowSeconds: number, named: boolean | null): PayoutStatus | null {
  const expiresAt = signed.authorization?.expires_at ?? 0;
  if (times === undefined || times.checkpointSeq !== signed.authorization?.checkpoint_seq) return named === false ? null : { kind: "pending", reason: "review", from: null, expiresAt };
  if (times.payableFrom === null || nowSeconds < times.payableFrom) return { kind: "pending", reason: "review", from: times.payableFrom, expiresAt };
  if (times.capped === true && times.uncappedFrom !== null && nowSeconds < times.uncappedFrom) return { kind: "pending", reason: "limit", from: times.uncappedFrom, expiresAt };
  return null;
}

/** Whether a payout waits for the node to read when the vault pays it, which no time is known for until it does. */
export function awaitsPayableTime(payouts: readonly Payout[]): boolean {
  return payouts.some(({ status }) => status.kind === "pending" && status.from === null);
}

/** Whether a node's list of payouts, `entries`, names when the vault pays each: unknown, `before`, while it lists none. */
export function timesNamed(entries: readonly PayoutEntry[], before: boolean | null): boolean | null {
  return entries.length === 0 ? before : entries.some((entry) => entry.payable_from !== undefined);
}

/**
 * The payment times the node's list names for each listed payout's latest authorization, by nonce, over those `held`: a daily-limit
 * refusal recorded against the same checkpoint is kept, and a node that names no time, or predates the fields, leaves a payout as it was.
 */
export function timesOf(held: Readonly<Record<number, PayoutTimes>>, entries: readonly PayoutEntry[], account: string): Record<number, PayoutTimes> {
  const times = { ...held };
  for (const { nonce, withdrawal, payable_from, uncapped_from } of entries) {
    const checkpointSeq = withdrawal !== null && withdrawal.nonce === nonce && withdrawal.account.toLowerCase() === account ? withdrawal.authorization?.checkpoint_seq : undefined;
    if (checkpointSeq === undefined || payable_from === undefined) continue;
    const before = held[nonce];
    times[nonce] = {
      checkpointSeq,
      payableFrom: typeof payable_from === "number" ? payable_from : null,
      uncappedFrom: typeof uncapped_from === "number" ? uncapped_from : null,
      ...(before?.capped === true && before.checkpointSeq === checkpointSeq ? { capped: true as const } : {}),
    };
  }
  return times;
}

/**
 * Records when the vault will pay payout `nonce` after it refused `signed` for its review period or its daily limit, so the row waits for
 * that time: the time the refusal names, else the one the node's list gave for the same checkpoint. Only while `address` is still connected.
 */
export function refusedUntil(store: ConsoleStore, address: string, nonce: number, signed: SignedWithdrawal, error: unknown): void {
  if (!(error instanceof Refusal)) return;
  const refusal = error;
  const state = store.getSnapshot();
  const checkpointSeq = signed.authorization?.checkpoint_seq;
  if (state.wallet?.address !== address || checkpointSeq === undefined) return;
  const listed = state.payoutTimes[nonce];
  const before = listed?.checkpointSeq === checkpointSeq ? listed : { checkpointSeq, payableFrom: null, uncappedFrom: null };
  const at = refusal.at ?? null;
  const times: PayoutTimes | null = refusal.reason === "ChallengeWindowOpen"
    ? { ...before, payableFrom: at ?? before.payableFrom }
    : refusal.reason === "YoungCheckpointCapReached" && (at ?? before.uncappedFrom) !== null
      ? { ...before, payableFrom: before.payableFrom ?? 0, uncappedFrom: at ?? before.uncappedFrom, capped: true }
      : null;
  if (times !== null) store.patch({ payoutTimes: { ...state.payoutTimes, [nonce]: times } });
}

/** The times `carried` from the node the session moved away from, under those the next node's list names, `current`, whose daily-limit refusals are kept for the same checkpoint. */
export function mergeTimes(carried: Readonly<Record<number, PayoutTimes>>, current: Readonly<Record<number, PayoutTimes>>): Record<number, PayoutTimes> {
  const times = { ...carried, ...current };
  for (const [nonce, held] of Object.entries(carried)) {
    const listed = current[Number(nonce)];
    if (held.capped === true && listed?.checkpointSeq === held.checkpointSeq) times[Number(nonce)] = { ...listed, capped: true };
  }
  return times;
}
