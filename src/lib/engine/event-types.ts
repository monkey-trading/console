/** The events the console reads from the log, tagged by `type` as the engine's `Event` is (`engine_core::event`). */

import type { AwardSeverity } from "./award-types";
import type { BinaryEvent } from "./binary-types";
import type { LevelEvent } from "./level-types";
import type { NoteTermsWire } from "./notes-types";
import type { Address, EligibilityClass, Fill, MarketId, OrderId, Reject } from "./types";

/** The events the console reads from the log, tagged by `type`. */
export type EngineEvent =
  | { type: "eligibility_attested"; account: Address; class: EligibilityClass }
  | { type: "deposited"; account: Address; amount: string }
  /** A vault deposit's custody step (adopted, finalised, or credited by a screening retry): the receipt names who it is for, and there is no `account` field. */
  | { type: "custody_deposit_changed"; receipt: { deposit_id: number; amount: string; beneficiary: { kind: "trader"; account: Address } | { kind: "house" } } }
  /** A screened vault deposit waiting on, or held by, the access source. A deposit for the house has no account, so `account` is null: it is nobody's. `reason` is the engine's snake-case `AccessReject`. */
  | { type: "deposit_pending" | "deposit_held"; chain_ref: string; account: Address | null; payer: Address | null; amount: string; reason: string }
  | { type: "order_accepted"; account: Address; client_id: number; order_id: OrderId }
  | { type: "order_rejected"; account: Address; client_id: number; reason: Reject }
  /** From V101, a multi-leg order whose legs all filled: `group` is the command's seq and `legs` pairs each leg's index in the request with the order id of its fill. */
  | { type: "multi_order_accepted"; account: Address; group: number; legs: [number, OrderId][] }
  /** From V101, a multi-leg order that filled nothing: `leg` is the index of the leg whose refusal it is, or null for the order as a whole. */
  | { type: "multi_order_rejected"; account: Address; leg: number | null; reason: Reject }
  | { type: "order_cancelled"; account: Address; order_id: OrderId; /** `linked` is the other leg of a pair (from V99): a fill, a cancel or a cancellation of its partner took it off the book; `split` is a share split that cancelled it. */
  reason: "client" | "unfillable" | "split" | "linked" }
  | ({ type: "fill" } & Fill)
  /** From V79, a position's take profit and stop loss set, triggered or removed. */
  | LevelEvent
  /** From V107, a binary option listed, bought or sold back, settled, and a holder's payout. */
  | BinaryEvent
  | { type: "close_out"; account: Address; equity: string; margin: string }
  | { type: "withdrawal_approved"; account: Address; amount: string; nonce: number }
  | { type: "withdrawal_queued"; account: Address; amount: string; requested_seq: number }
  | { type: "withdrawal_queue_updated"; account: Address; requested_seq: number; remaining: string }
  | { type: "withdrawal_rejected"; account: Address; amount: string; reason: Reject }
  | { type: "emission_allocated"; account: Address; period: number; weight: string; amount: string }
  | { type: "emission_period_closed"; period: number; budget: string; allocated: string; cancelled: string }
  /** An account's share of a closed distribution epoch, in USDC base units, added to the cumulative distribution the vault pays. */
  | { type: "distribution_allocated"; account: Address; epoch: number; amount: string }
  /** From the engine's V47, the operator's share of a closed distribution epoch, in USDC base units, to the candidate seated under the key in effect. */
  | { type: "operator_share_allocated"; account: Address; epoch: number; amount: string }
  /** From V89, a bug bounty award a passed vote approved for `account`, queued under `award`; the amount is in USDC base units. */
  | { type: "award_approved"; award: number; proposal: number; account: Address; severity: AwardSeverity; advisory: string; amount: string }
  /** From V89, what the close of `epoch` paid award `award`, added to `account`'s cumulative distribution; `owed` is what is left of it, in USDC base units. */
  | { type: "award_paid"; award: number; account: Address; epoch: number; amount: string; owed: string }
  | { type: "financing"; account: Address; market: MarketId; amount: string }
  | { type: "bad_debt"; account: Address; amount: string }
  /** Signed USD realised by closing the fraction a split rounded off a position; counts toward emission weight like a fill's result. */
  | { type: "corporate_cash_in_lieu"; id: string; market: MarketId; account: Address; amount: string }
  | { type: "eligibility_rejected"; account: Address; reason: Reject }
  | { type: "prices_rejected"; market: MarketId; reason: string }
  | { type: "market_opened"; market: MarketId }
  | { type: "market_closed"; market: MarketId }
  | { type: "stress_changed"; market: MarketId; level: number }
  | { type: "session_key_registered"; account: Address; session_key: Address; expires_at: number }
  | { type: "session_key_revoked"; account: Address; session_key: Address }
  | { type: "session_key_rejected"; account: Address; session_key: Address; reason: Reject }
  /** The operator registry turned rotation on or off, mirrored. */
  | { type: "rotation_switched"; enabled: boolean; election_cancelled: boolean }
  /** An election the operator registry made, mirrored; `admin_key` signs admin commands from `effective_at`. */
  | { type: "operator_elected"; epoch: number; candidate: Address; admin_key: Address; effective_at: number }
  /** From V51, a rotation set the operator schedule adopted, mirrored; it takes effect on chain at `effective_at`. */
  | { type: "rotation_set_adopted"; set: number; epoch: number; effective_at: number }
  /** From V51, a turn the schedule assigned, mirrored; `admin_key` signs from `applies_at`. A skip or a promotion reassigns a turn already drawn. */
  | { type: "turn_assigned"; turn: number; position: number; reason: "draw" | "skip" | "promotion"; candidate: Address; admin_key: Address; applies_at: number }
  /** From V51, a turn assignment credited but refused, so the key in effect stays. */
  | { type: "turn_refused"; turn: number; position: number; cause: "draw" | "skip" | "promotion"; candidate: Address; admin_key: Address; reason: string }
  /** From V51, the turn's member started sequencing it, in an enclave running `release`. */
  | { type: "turn_taken"; turn: number; candidate: Address; release: string }
  /** From V51, a `TurnTaken` the engine refused. */
  | { type: "turn_taken_rejected"; reason: string }
  /** From V56, a passed normal change mirrored, which applies from `applies_at`. */
  | { type: "proposal_scheduled"; proposal: number; applies_at: number }
  /** From V56, a passed fast-path proposal mirrored and in force as a restriction until `expires_at`. */
  | { type: "restriction_applied"; proposal: number; expires_at: number }
  /** From V56, a passed proposal the rules refused, which changes nothing. */
  | { type: "proposal_refused"; proposal: number; reason: string }
  /** From V56, a restriction whose lifetime ran out. */
  | { type: "restriction_lapsed"; proposal: number }
  /** From V95, cash an account moved into senior notes, and the holding's claim after it. */
  | { type: "notes_subscribed"; account: Address; amount: string; claim: string }
  /** From V95, a redemption queued under `ticket`, due at `due` (Unix ms). */
  | { type: "notes_redemption_queued"; account: Address; ticket: number; amount: string; due: number }
  /** From V95, a queued redemption paid: the claim it took, the note's value then, the cash paid and the claim left. */
  | { type: "notes_redeemed"; account: Address; ticket: number; amount: string; value: string; paid: string; claim: string }
  | { type: "notes_rejected"; account: Address; amount: string; reason: Reject }
  /** From V95, the coupon an epoch close accrued into every holding. */
  | { type: "notes_accrued"; epoch: number; until: number; accrued: string; claims: string }
  /** From V95, the terms in force from a vote, or with `applies_at` a change that waits until then. */
  | { type: "note_terms_set"; terms: NoteTermsWire; applies_at?: number }
  /** From V94, the owner `account` opened its sub-account `index` at `sub_account`; the owner's history alone holds it. */
  | { type: "sub_account_opened"; account: Address; sub_account: Address; index: number }
  | { type: "sub_account_rejected"; account: Address; index: number; reason: Reject }
  /** From V94, cash left `account` for `to`, another of its owner's accounts, and reached it as the paired `funds_received`. */
  | { type: "funds_transferred"; account: Address; to: Address; amount: string }
  | { type: "funds_received"; account: Address; from: Address; amount: string }
  | { type: "transfer_rejected"; account: Address; to: Address; amount: string; reason: Reject }
  | { type: "admin_applied" }
  | { type: "admin_rejected"; reason: string };
