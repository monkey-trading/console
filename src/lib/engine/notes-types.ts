/**
 * The senior notes' wire shapes (from V95), field for field as `engine_core::notes` and
 * `crates/node/src/api/notes.rs` serialize them: amounts are decimal strings in USD, times are
 * Unix milliseconds, and rates are whole basis points.
 */

import type { Address, RequestAuth } from "./types";

/** What governs the notes: the terms in force, which only a passed vote of the rotation set changes. */
export interface NoteTermsWire {
  /** The coupon, in bps a year. */
  coupon_bps: number;
  /** The share each volume tier adds to the coupon, in bps of it, by tier; a tier past the list takes its last entry, and an empty list adds nothing. */
  tier_boosts_bps: number[];
  /** k, the most the claims may be, in bps of the junior equity: 30,000 is three times it, and 0 closes the notes. */
  coverage_bps: number;
  /** How long after its request a redemption is due. */
  redemption_notice_ms: number;
  /** How long after a vote applies it a change worse for holders waits while notes are outstanding. */
  cut_notice_ms: number;
}

/** A change of terms a vote applied that waits out the cut notice. */
export interface WaitingTermsWire {
  terms: NoteTermsWire;
  applies_at: number;
}

/** One queued redemption of `GET /v1/notes`. */
export interface RedemptionWire {
  ticket: number;
  account: Address;
  /** The claim it takes, paid at a note's value when it is paid. */
  amount: string;
  due: number;
  /** Whether it takes the whole claim, the coupon accrued while it waits included. */
  whole: boolean;
}

/** `GET /v1/notes`. */
export interface NotesView {
  /** Absent (`null`) until the notes are initialised; with none, nothing can be subscribed. */
  terms: NoteTermsWire | null;
  /** Present only while a change of terms waits. */
  waiting?: WaitingTermsWire;
  /** Every holding's claim, summed. */
  claims: string;
  /** What a note is worth as a share of its claim: 1 while the junior equity is positive. */
  value: string;
  notes_value: string;
  nav: string;
  junior_nav: string;
  /** The most the claims may be now. */
  capacity: string;
  /** What a subscription may add now. */
  available: string;
  holders: number;
  queued: number;
  /** The first 100 queued redemptions, in the order they are paid. */
  queue: RedemptionWire[];
}

/** An account's holding in `GET /v1/accounts/{address}`; absent while it holds none. */
export interface HoldingWire {
  /** What the account is owed at a note's full value, its coupon to `accrued_to` included. */
  claim: string;
  accrued_to: number;
  /** What the claim is worth now. */
  value: string;
  /** The part of the claim a queued redemption names. */
  redeeming: string;
}

/** The body of `POST /v1/notes/subscribe` and `/v1/notes/redeem`; only a redemption sets `whole`. */
export interface NotesRequest {
  account: Address;
  amount: string;
  whole?: boolean;
  auth?: RequestAuth;
}

/** A request the notes' rules refuse, with the engine's own reason. */
export type NotesReject = { kind: "notes_refused"; reason: string };
