/** What the senior notes page shows and checks, worked out from the notes read and the account read (`GET /v1/notes`, `GET /v1/accounts/{address}`). */

import type { HoldingWire, NoteTermsWire, NotesView, RedemptionWire, WaitingTermsWire } from "./engine/notes-types";
import { fixedFromInt, fixedFromWire, formatFixedPlaces, formatUsd, minFixed, parseFixed, type Fixed } from "./fixed";
import { formatRate } from "./format";
import { MAX_INPUT } from "./levels";
import { formatSpanWords, formatStampWithYear } from "./time";

/** The least a subscription or a partial redemption may be, in USDC (`MIN_NOTES` in `engine_core::notes`). */
export const MINIMUM_AMOUNT: Fixed = fixedFromInt(10);
/** Where an amount the field cannot read is told, as the withdrawal form tells it. */
export const AMOUNT_HINT = "Enter the amount in digits, using a decimal point if needed, for example 1250.50.";

/** An account's holding as the console keeps it: what it is owed at a note's full value, what that is worth now, and the part a queued redemption names. */
export interface HoldingModel {
  claim: Fixed;
  /** The time the claim was last accrued to, in Unix milliseconds. */
  accruedTo: number;
  value: Fixed;
  redeeming: Fixed;
}

/** The holding the account read gave, or undefined while it holds none or a figure is malformed. */
export function decodeHolding(wire: HoldingWire | undefined): HoldingModel | undefined {
  if (wire === undefined) return undefined;
  const claim = parseFixed(wire.claim);
  const value = parseFixed(wire.value);
  const redeeming = parseFixed(wire.redeeming);
  return claim === null || value === null || redeeming === null || !Number.isSafeInteger(wire.accrued_to) ? undefined : { claim, accruedTo: wire.accrued_to, value, redeeming };
}

/** What an amount of zero is told, apart from text that cannot be read. */
const ZERO_HINT = "Enter an amount above zero.";

/** The hint for typed text that parsed to no amount: zero is named, anything else is text that is not a number. */
const unreadHint = (text: string): string => (parseFixed(text.trim()) === 0n ? ZERO_HINT : AMOUNT_HINT);

/** Whether the notes take subscriptions: closed while their terms are absent or their capacity multiple is zero, full while none is left, else open. */
export type NotesStanding = "closed" | "full" | "open";

/** The notes' standing from the read. */
export function standingOf(view: NotesView): NotesStanding {
  if (view.terms === null || view.terms.coverage_bps === 0) return "closed";
  return fixedFromWire(view.available) <= 0n ? "full" : "open";
}

/** The share of the coupon, in bps of it, that volume tier `tier` adds: its own entry, else the last, else none (`NoteTerms::boost_bps` in `engine_core::notes`). */
export function boostBpsOf(terms: NoteTermsWire, tier: number): number {
  return terms.tier_boosts_bps[tier] ?? terms.tier_boosts_bps[terms.tier_boosts_bps.length - 1] ?? 0;
}

/** The yearly rate a holder at volume tier `tier` earns, in whole bps, rounded down: the coupon raised by the tier's boost. */
export function rateBpsOf(terms: NoteTermsWire, tier: number): number {
  return Math.floor((terms.coupon_bps * (10_000 + boostBpsOf(terms, tier))) / 10_000);
}

/** A multiple of the house's own equity as a figure: `30000` is `3`, `25000` is `2.5`. */
export function formatMultiple(bps: number): string {
  const whole = Math.floor(bps / 10_000);
  const part = String(bps % 10_000).padStart(4, "0").replace(/0+$/, "");
  return part === "" ? String(whole) : `${whole}.${part}`;
}

/** What a note is worth as a share of its claim, as a percentage rounded down to two places. */
export function formatValueShare(view: NotesView): string {
  return formatRate(Number((fixedFromWire(view.value) * 10_000n) / 1_000_000_000n));
}

/** The account's queued redemption in the read's first 100, or null: none queued, or it is beyond the list. */
export function ownRedemption(view: NotesView, address: string): RedemptionWire | null {
  return view.queue.find((entry) => entry.account.toLowerCase() === address.toLowerCase()) ?? null;
}

/** The most a subscription may be now: the smaller of the account's withdrawable cash and what the notes can still take. */
export function subscribeLimit(withdrawable: Fixed, view: NotesView): Fixed {
  return minFixed(withdrawable, fixedFromWire(view.available));
}

/** What an amount typed to subscribe lacks, or null: the amount unread, below the minimum, or above `limit`. */
export function subscribeProblem(value: Fixed | null, text: string, limit: Fixed): string | null {
  if (text.trim() !== "" && value === null) return unreadHint(text);
  if (value === null) return null;
  if (value < MINIMUM_AMOUNT) return "The minimum subscription is 10 USDC.";
  if (value > limit) return `You can subscribe at most ${formatUsd(limit)} at the moment, which is the smaller of your withdrawable cash and the capacity the notes have left.`;
  return null;
}

/** What an amount typed to redeem lacks, or null: the amount unread, below the minimum without being the whole holding, or above the claim. */
export function redeemProblem(value: Fixed | null, text: string, claim: Fixed): string | null {
  if (text.trim() !== "" && value === null) return unreadHint(text);
  if (value === null) return null;
  if (value > claim) return "The amount is more than your holding. To redeem all of it, press All.";
  if (value < MINIMUM_AMOUNT && value < claim) return "The minimum redemption is 10 USDC, unless you redeem your whole holding.";
  return null;
}

/** Whether a typed redemption takes the whole holding, as the engine reads it (`check_redemption`): an amount of at least the claim does, and signs `whole`, so a coupon accrued since the read is not left behind. The form refuses an amount above the claim before it gets here, since it cannot be cancelled once queued. */
export const takesWhole = (value: Fixed, claim: Fixed): boolean => value >= claim;

/** A claim as a field takes it back, at the engine's nine places and without grouping or trailing zeros: `1000.000000048`. */
export const plainAmount = (value: Fixed): string => formatFixedPlaces(value, 9).replaceAll(",", "").replace(/\.?0+$/, "");

/** What the redemption field holds: the typed text, and whether All chose the whole holding, which typing again undoes. */
export interface RedeemDraft {
  text: string;
  whole: boolean;
}

/** The empty redemption field. */
export const EMPTY_REDEEM: RedeemDraft = { text: "", whole: false };

/** The field after All: the claim at full precision, and the whole holding chosen, so the claim growing before the request is sent cannot leave a part of it behind. */
export const wholeDraft = (claim: Fixed): RedeemDraft => ({ text: plainAmount(claim), whole: true });

/**
 * The request a redemption field makes of `claim`: the whole holding, signed as such, when All chose it or the amount reaches the claim; else the amount; null while the field names none.
 * A whole holding names the claim, or the engine's input limit when the claim has grown past it: the engine refuses an amount past the limit before it reads `whole`, then takes the whole claim.
 */
export function redeemRequestOf(draft: RedeemDraft, value: Fixed | null, claim: Fixed): { amount: Fixed; whole: boolean } | null {
  if (draft.whole || (value !== null && takesWhole(value, claim))) return { amount: minFixed(claim, MAX_INPUT), whole: true };
  return value === null ? null : { amount: value, whole: false };
}

/** What the redemption field lacks, or null: a whole holding chosen with All has no amount to check. */
export const redeemDraftProblem = (draft: RedeemDraft, value: Fixed | null, claim: Fixed): string | null => (draft.whole ? null : redeemProblem(value, draft.text, claim));

/** A notice period as a sentence says it: `28 days`. */
export const formatNotice = (ms: number): string => formatSpanWords(ms);

/** A time as the page states it, in UTC with the year: `2026-12-30 08:00 UTC`. */
export const formatDue = (ms: number): string => `${formatStampWithYear(ms)} UTC`;

/** Each volume tier's boost as the Terms panel lists it: `Tier 0: +0.00% of the coupon, Tier 1: +10.00% of the coupon`; empty while the terms list none. */
export const describeBoosts = (boostsBps: readonly number[]): string => boostsBps.map((boost, tier) => `Tier ${tier}: +${formatRate(boost)} of the coupon`).join(", ");

/** The sentences that say what a waiting change of terms changes, each naming the old and the new figure. */
export function describeWaiting(current: NoteTermsWire, waiting: WaitingTermsWire): string[] {
  const next = waiting.terms;
  const lines = [`A change to the terms of the notes, approved by a vote, applies on ${formatDue(waiting.applies_at)}.`];
  if (next.coupon_bps !== current.coupon_bps) lines.push(`The coupon changes from ${formatRate(current.coupon_bps)} to ${formatRate(next.coupon_bps)} a year.`);
  if (next.tier_boosts_bps.join() !== current.tier_boosts_bps.join()) lines.push(`The boosts that volume tiers add to the coupon change from ${describeBoosts(current.tier_boosts_bps) || "none"} to ${describeBoosts(next.tier_boosts_bps) || "none"}.`);
  if (next.coverage_bps !== current.coverage_bps) lines.push(`The capacity of the notes changes from ${formatMultiple(current.coverage_bps)} to ${formatMultiple(next.coverage_bps)} times the house's own equity.`);
  if (next.redemption_notice_ms !== current.redemption_notice_ms) lines.push(`The notice before a redemption is paid changes from ${formatNotice(current.redemption_notice_ms)} to ${formatNotice(next.redemption_notice_ms)}.`);
  if (next.cut_notice_ms !== current.cut_notice_ms) lines.push(`The notice before a change that is worse for holders applies changes from ${formatNotice(current.cut_notice_ms)} to ${formatNotice(next.cut_notice_ms)}.`);
  return lines;
}
