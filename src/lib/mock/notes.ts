/**
 * The mock's senior notes, following `engine_core::notes`: a subscription moves withdrawable cash into a claim at par, a coupon
 * accrues into every claim at each staking period's end, a redemption queues until its notice has run and is then paid at a
 * note's value, and the notes' value falls only once the house's own equity is gone. Where the mock differs: the house holds no
 * donated capital, so below the staking floor the notes have no capacity, and its notices are minutes, not weeks.
 */

import type { ActionResult, NotesRoutes } from "../engine/client";
import type { HoldingWire, NotesRequest, NotesView, RedemptionWire } from "../engine/notes-types";
import type { EngineEvent, Reject } from "../engine/types";
import { divFixedDown, fixedFromInt, fixedToWire, maxFixed, minFixed, mulFixedDown, parseFixed, SCALE, type Fixed } from "../fixed";
import { houseNav, tierOfAccount } from "./accounts";
import { withdrawable } from "./funds";
import { checkAccess, identifySigner } from "./orders";
import { EPOCH_MS, FLOOR_USD } from "./monkey-state";
import type { MockHolding } from "./notes-state";
import type { MockState } from "./state";

const MINIMUM_AMOUNT: Fixed = fixedFromInt(10);
const YEAR_MS = 365 * 86_400_000;
/** The most queued redemptions the read lists. */
const QUEUE_SHOWN = 100;

/** The claims summed. */
function claimsOf(state: MockState): Fixed {
  let total = 0n;
  for (const holding of state.notes.holdings.values()) total += holding.claim;
  return total;
}

/** What a note is worth as a share of its claim: 1 while the house's net asset value covers the claims, else that value pro rata, never below zero. */
export function noteValue(state: MockState): Fixed {
  const claims = claimsOf(state);
  const nav = houseNav(state);
  return claims === 0n || nav >= claims ? SCALE : nav <= 0n ? 0n : divFixedDown(nav, claims);
}

/** The claims at a note's value, rounded down: what the house owes its note holders now. */
export function notesValue(state: MockState): Fixed {
  return mulFixedDown(claimsOf(state), noteValue(state));
}

/** The junior equity: net asset value less the claims while it covers them, and the most that is left of it otherwise. */
function juniorOf(state: MockState): Fixed {
  const nav = houseNav(state);
  return nav >= claimsOf(state) ? nav - claimsOf(state) : minFixed(nav, 0n);
}

/** The most the claims may be: k of the junior equity, counted in full from the staking floor up and below it only as far as donated capital reaches, which the mock has none of. */
function capacityOf(state: MockState): Fixed {
  const junior = juniorOf(state);
  const counted = junior >= FLOOR_USD ? junior : 0n;
  return (maxFixed(counted, 0n) * BigInt(state.notes.terms.coverage_bps)) / 10_000n;
}

/** Accrues `holding` to `until` at the coupon and the boost of the holder's volume tier, rounded down. */
function accrue(state: MockState, address: string, holding: MockHolding, until: number): Fixed {
  const { terms } = state.notes;
  const tier = tierOfAccount(state, state.account(address)).tier;
  const boost = terms.tier_boosts_bps[tier] ?? terms.tier_boosts_bps[terms.tier_boosts_bps.length - 1] ?? 0;
  const elapsed = Math.max(0, until - holding.accruedTo);
  const added = (holding.claim * BigInt(terms.coupon_bps) * BigInt(10_000 + boost) * BigInt(elapsed)) / (100_000_000n * BigInt(YEAR_MS));
  holding.claim += added;
  holding.accruedTo = Math.max(holding.accruedTo, until);
  return added;
}

/** Accrues every holding to the end of each staking period that has ended since the last accrual, one event for each. */
export function accrueNotes(state: MockState): EngineEvent[] {
  const { notes, monkey } = state;
  const events: EngineEvent[] = [];
  for (;;) {
    const epoch = Math.floor((notes.accruedEpochEnd - monkey.startMs) / EPOCH_MS);
    const until = monkey.startMs + (epoch + 1) * EPOCH_MS;
    if (until > state.now) break;
    notes.accruedEpochEnd = until;
    if (notes.holdings.size === 0) continue;
    let accrued = 0n;
    for (const [address, holding] of notes.holdings) accrued += accrue(state, address, holding, until);
    events.push({ type: "notes_accrued", epoch, until, accrued: fixedToWire(accrued), claims: fixedToWire(claimsOf(state)) });
  }
  return events;
}

/** Pays the queued redemptions that are due, in ticket order and while the house's cash covers them, at a note's value now. */
export function payNotes(state: MockState): EngineEvent[] {
  const { notes } = state;
  const events: EngineEvent[] = [];
  for (const entry of [...notes.queue]) {
    const holding = notes.holdings.get(entry.account);
    if (entry.due > state.now || holding === undefined) break;
    const amount = entry.whole ? holding.claim : minFixed(entry.amount, holding.claim);
    const value = noteValue(state);
    const paid = mulFixedDown(amount, value);
    if (paid > state.houseCash) break;
    state.houseCash -= paid;
    state.account(entry.account).balance += paid;
    holding.claim -= amount;
    holding.redeeming = 0n;
    if (holding.claim === 0n) notes.holdings.delete(entry.account);
    notes.queue.splice(notes.queue.indexOf(entry), 1);
    events.push({ type: "notes_redeemed", account: entry.account, ticket: entry.ticket, amount: fixedToWire(amount), value: fixedToWire(value), paid: fixedToWire(paid), claim: fixedToWire(holding.claim) });
  }
  return events;
}

/** `GET /v1/notes`. */
export function notesView(state: MockState): NotesView {
  const { notes } = state;
  const claims = claimsOf(state);
  const capacity = capacityOf(state);
  const queue: RedemptionWire[] = notes.queue.slice(0, QUEUE_SHOWN).map((entry) => ({ ticket: entry.ticket, account: entry.account, amount: fixedToWire(entry.amount), due: entry.due, whole: entry.whole }));
  return {
    terms: notes.terms, claims: fixedToWire(claims), value: fixedToWire(noteValue(state)), notes_value: fixedToWire(notesValue(state)),
    nav: fixedToWire(houseNav(state)), junior_nav: fixedToWire(juniorOf(state)), capacity: fixedToWire(capacity), available: fixedToWire(maxFixed(capacity - claims, 0n)),
    holders: notes.holdings.size, queued: notes.queue.length, queue,
  };
}

/** An account's holding as the account read gives it, or undefined while it holds none. */
export function holdingOf(state: MockState, address: string): HoldingWire | undefined {
  const holding = state.notes.holdings.get(address.toLowerCase());
  if (holding === undefined) return undefined;
  return { claim: fixedToWire(holding.claim), accrued_to: holding.accruedTo, value: fixedToWire(mulFixedDown(holding.claim, noteValue(state))), redeeming: fixedToWire(holding.redeeming) };
}

/** A request's refusal, as the log records it. */
function refuse(state: MockState, req: NotesRequest, command: "access_subscribe_notes" | "access_redeem_notes", reason: Reject): ActionResult {
  const events: EngineEvent[] = [{ type: "notes_rejected", account: req.account, amount: req.amount, reason }];
  return { seq: state.emit({ type: command }, events).seq, events };
}

const notesRefused = (reason: string) => ({ kind: "notes_refused", reason }) as const;

/**
 * Subscribes: moves `amount` of the account's withdrawable cash into its notes at par, in the engine's order of checks.
 * Error cases (as HTTP errors):
 * - the region is refused (403) or the request's signature fields are wrong (see `identifySigner`)
 */
export function subscribeNotes(state: MockState, req: NotesRequest): ActionResult {
  checkAccess(state);
  const key = req.account.toLowerCase();
  const signer = identifySigner(state, req.account, state.account(req.account), req.auth);
  if (signer.kind === "session") return refuse(state, req, "access_subscribe_notes", { kind: "session_key_scope" });
  const amount = parseFixed(req.amount);
  const holding = state.notes.holdings.get(key);
  if (req.whole === true) return refuse(state, req, "access_subscribe_notes", notesRefused("a subscription names its amount, not the whole claim"));
  if (amount === null || amount < MINIMUM_AMOUNT) return refuse(state, req, "access_subscribe_notes", notesRefused("a subscription is at least 10 USD"));
  const available = withdrawable(state, req.account);
  if (amount > available) return refuse(state, req, "access_subscribe_notes", { kind: "insufficient_funds", available: fixedToWire(available) });
  if (state.notes.terms.coverage_bps === 0) return refuse(state, req, "access_subscribe_notes", notesRefused("the senior notes are closed"));
  if (holding !== undefined && holding.redeeming > 0n) return refuse(state, req, "access_subscribe_notes", notesRefused("a redemption of the account's notes is queued"));
  // The capacity is read with the coupon the holding has accrued, which the subscription commits.
  if (holding !== undefined) accrue(state, key, holding, state.now);
  const capacity = capacityOf(state);
  if (claimsOf(state) + amount > capacity) return refuse(state, req, "access_subscribe_notes", notesRefused(`the notes' claims would pass their capacity, ${fixedToWire(capacity)} USD`));
  state.account(req.account).balance -= amount;
  state.houseCash += amount;
  const held = holding ?? { claim: 0n, accruedTo: state.now, redeeming: 0n };
  held.claim += amount;
  state.notes.holdings.set(key, held);
  const events: EngineEvent[] = [{ type: "notes_subscribed", account: req.account, amount: fixedToWire(amount), claim: fixedToWire(held.claim) }];
  return { seq: state.emit({ type: "access_subscribe_notes" }, events).seq, events };
}

/**
 * Redeems: queues `amount` of the account's claim, or all of it, due after the notice and no earlier than the ticket before it.
 * Error cases (as HTTP errors):
 * - the region is refused (403) or the request's signature fields are wrong (see `identifySigner`)
 */
export function redeemNotes(state: MockState, req: NotesRequest): ActionResult {
  checkAccess(state);
  const key = req.account.toLowerCase();
  const signer = identifySigner(state, req.account, state.account(req.account), req.auth);
  if (signer.kind === "session") return refuse(state, req, "access_redeem_notes", { kind: "session_key_scope" });
  const amount = parseFixed(req.amount);
  const holding = state.notes.holdings.get(key);
  if (holding === undefined) return refuse(state, req, "access_redeem_notes", notesRefused("the account holds no notes"));
  if (holding.redeeming > 0n) return refuse(state, req, "access_redeem_notes", notesRefused("a redemption of the account's notes is already queued"));
  if (amount === null || amount <= 0n) return refuse(state, req, "access_redeem_notes", notesRefused("a redemption names an amount above nothing and in range"));
  accrue(state, key, holding, state.now);
  const whole = req.whole === true || amount >= holding.claim;
  if (!whole && amount < MINIMUM_AMOUNT) return refuse(state, req, "access_redeem_notes", notesRefused("a redemption is at least 10 USD, or the whole claim"));
  const named = whole ? holding.claim : amount;
  const earliest = state.notes.queue[state.notes.queue.length - 1]?.due ?? 0;
  const due = Math.max(state.now + state.notes.terms.redemption_notice_ms, earliest);
  const ticket = state.notes.nextTicket++;
  state.notes.queue.push({ ticket, account: key, amount: named, due, whole });
  holding.redeeming = named;
  const events: EngineEvent[] = [{ type: "notes_redemption_queued", account: req.account, ticket, amount: fixedToWire(named), due }];
  return { seq: state.emit({ type: "access_redeem_notes" }, events).seq, events };
}

/** The notes' routes as the mock client serves them. */
export const mockNotes = (state: MockState): NotesRoutes => ({
  view: async () => notesView(state),
  subscribe: async (request) => subscribeNotes(state, request),
  redeem: async (request) => redeemNotes(state, request),
});
