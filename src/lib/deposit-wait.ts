/**
 * Why a deposit the server has not credited is waiting or held, and what the trader can do (monkey-trading/console#582): the
 * deposits the account's history last left pending or held by their eligibility check, each confirmed by its access route
 * (`GET /v1/access/pending/{chain_ref}` or `/v1/access/holds/{chain_ref}`), and their reasons in plain words.
 */

import type { AccessReject } from "./engine/access-types";
import type { HistoryEvent } from "./engine/types";

/** A deposit the history last left waiting or held, under its custody reference. */
export interface WaitingDeposit {
  chainRef: string;
  /** Where the newest event of the deposit sits in the history, `<seq>:<index>`. */
  cursor: string;
  /** In USD, the engine's nine-place decimal. */
  amount: string;
  held: boolean;
  reason: AccessReject;
}

/** Why a deposit waits or is held, and what the trader can do about it; no action releases a held deposit. */
export interface WaitText {
  why: string;
  action: string | null;
}

/** The reasons that say the check could not be made at the moment, which the server repeats by itself. */
const UNCHECKED: ReadonlySet<AccessReject> = new Set(["protocol_inactive", "policy_missing", "evidence_missing", "source_not_configured", "peer_unknown", "source_unavailable", "source_invalid", "evidence_mismatch", "evidence_stale"]);

/** What the server does by itself for a deposit whose check it repeats. */
const AUTOMATIC = "The trading server repeats the check automatically and will credit the deposit as soon as it succeeds. You do not need to do anything.";

/**
 * The deposits the account's history, newest first, last left pending or held, one per reference and newest first: a later
 * event of a deposit replaces an earlier one, so a deposit held after waiting reads as held.
 */
export function waitingDeposits(history: readonly HistoryEvent[]): WaitingDeposit[] {
  const seen = new Set<string>();
  const waiting: WaitingDeposit[] = [];
  for (const event of history) {
    if ((event.type !== "deposit_pending" && event.type !== "deposit_held") || seen.has(event.chain_ref)) continue;
    seen.add(event.chain_ref);
    waiting.push({ chainRef: event.chain_ref, cursor: event.cursor, amount: event.amount, held: event.type === "deposit_held", reason: event.reason as AccessReject });
  }
  return waiting;
}

/** Why a waiting deposit waits, and what releases it. */
function pendingText(reason: AccessReject): WaitText {
  if (reason === "eligibility_required") return { why: "This deposit is waiting because your eligibility has not yet been declared.", action: "The deposit will be credited as soon as you sign the eligibility declaration in the account setup." };
  if (reason === "account_unknown" || reason === "jurisdiction_unknown") return { why: "This deposit is waiting because the eligibility check has not yet been able to confirm your account.", action: AUTOMATIC };
  if (reason === "payer_unknown") return { why: "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.", action: AUTOMATIC };
  if (UNCHECKED.has(reason)) return { why: "This deposit is waiting because the eligibility check could not be completed when the deposit arrived.", action: AUTOMATIC };
  return { why: "This deposit is waiting for its eligibility check to be completed.", action: AUTOMATIC };
}

/** Why a held deposit is held; nothing releases it. */
function heldText(reason: AccessReject): WaitText {
  if (reason === "account_sanctioned") return { why: "This deposit is held and will not be credited, because the eligibility check identified your account as subject to sanctions.", action: null };
  if (reason === "payer_sanctioned") return { why: "This deposit is held and will not be credited, because the eligibility check identified the address that paid it as subject to sanctions.", action: null };
  if (reason === "payer_missing") return { why: "This deposit is held and will not be credited, because the vault's record of it does not name the address that paid it.", action: null };
  return { why: "This deposit is held and will not be credited, because it did not pass the eligibility check.", action: null };
}

/**
 * `deposit` as its access route reads now: a waiting deposit the pending route no longer holds has been credited or held, and
 * one the hold route no longer holds has left it, so either is gone (null); a hold's reason is the route's.
 */
export function confirmed(deposit: WaitingDeposit, route: { held: boolean; reason?: AccessReject } | null): WaitingDeposit | null {
  if (route === null) return null;
  return route.reason === undefined ? deposit : { ...deposit, reason: route.reason };
}

/** What releases a waiting deposit of an account that has not declared, whatever else it waits for. */
const DECLARE = "The deposit will be credited only once you sign the eligibility declaration in the account setup.";

/**
 * What the Funding page says of a deposit that waits or is held for `reason`, given whether the account has declared its
 * eligibility now (null while that is not known): an account that has not declared must declare whatever else the deposit
 * waits for, and a deposit that waited for a declaration since recorded is credited at the next check.
 */
export function waitText(held: boolean, reason: AccessReject, declared: boolean | null = null): WaitText {
  if (held) return heldText(reason);
  if (declared === false) return { why: pendingText(reason).why, action: DECLARE };
  if (declared === true && reason === "eligibility_required") return { why: "This deposit was waiting for your eligibility declaration, which has now been recorded.", action: AUTOMATIC };
  return pendingText(reason);
}
