/**
 * The check of an overnight financing charge from the account's history (monkey-trading/console#581): the account's charges
 * at each rollover the charging command ran, read from the server's signed `GET /v1/accounts/{address}/financing/{seq}`,
 * and whether their path leads to the root the rollover's `financing_applied` event logs, checked in the browser.
 */

import { readProof, verifyProof, type FinancingCharge, type FinancingView } from "./engine/financing-proof";
import type { MarketId } from "./engine/types";
import { formatUsd, type Fixed } from "./fixed";
import { formatStampWithYear } from "./time";

/** One rollover's check: the charges matched the published record, did not, or the rollover charged the account nothing. */
export type RolloverCheck = { kind: "verified" | "mismatch"; at: number; charges: FinancingCharge[] } | { kind: "uncharged"; at: number };

/** What a check says while it runs and once it has: still reading, read, no longer held by the server, or failed. */
export type ChargeCheck = { kind: "reading" } | { kind: "read"; rollovers: RolloverCheck[] } | { kind: "not_held" } | { kind: "failed" };

/** The seq of the command a history cursor (`<seq>:<index>`) names, or null for a malformed one. */
export function seqOfCursor(cursor: string): number | null {
  const seq = Number(cursor.split(":")[0]);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
}

/**
 * Each rollover's check of `account`'s charges in `view`. A proof that is malformed, names another account or does not lead
 * to the rollover's root is a mismatch: its charges are shown, and said not to match.
 */
export function checkRollovers(view: FinancingView, account: string): RolloverCheck[] {
  return view.rollovers.map((rollover) => {
    if (rollover.proof === null) return { kind: "uncharged", at: rollover.at };
    const proof = readProof(rollover.proof);
    if (proof === null) return { kind: "mismatch", at: rollover.at, charges: [] };
    const ours = proof.account.toLowerCase() === account.toLowerCase();
    return { kind: ours && verifyProof(proof, rollover.root) ? "verified" : "mismatch", at: rollover.at, charges: proof.charges };
  });
}

/** What the check says while it reads. */
export const CHECKING = "Checking this charge…";
/** What the check says when the server no longer holds the record. */
export const NOT_HELD = "The trading server no longer holds the record of this overnight financing, so this charge cannot be checked here.";
/** What the check says when the read failed. */
export const CHECK_FAILED = "This charge could not be checked at the moment. Please close the check and try again later.";

/** The heading of one rollover's check: the time it charged for, in UTC. */
export const rolloverHeading = (at: number): string => `Overnight financing at ${formatStampWithYear(at)} UTC`;

/** The verdict on one rollover's charges, as a sentence. */
export function verdictText(check: RolloverCheck): string {
  if (check.kind === "uncharged") return "This overnight financing did not charge your account.";
  if (check.kind === "verified") return "These charges match the record of this overnight financing that the trading server published, so they are confirmed.";
  return "These charges do not match the record of this overnight financing that the trading server published, so they cannot be confirmed.";
}

/** One position's charge as a line: its market, and the amount charged or, when negative, credited. */
export function chargeLine(charge: { market: MarketId; amount: Fixed }, symbolOf: (id: MarketId) => string): string {
  const credited = charge.amount < 0n;
  return `${symbolOf(charge.market)}: ${formatUsd(credited ? -charge.amount : charge.amount)} ${credited ? "credited" : "charged"}`;
}
