/** What the node's refusals of opening a sub-account and of moving cash between accounts say, in the console's words. */

import { EngineError } from "./engine/client";
import type { Reject } from "./engine/types";
import { SUB_ACCOUNT_WITHDRAW_NOTE, SUB_ACCOUNTS_UNAVAILABLE, subAccountName } from "./sub-accounts";

/** The refusals only the sub-account requests raise. */
export type SubAccountReject = Extract<Reject, { kind: "sub_account_index" | "too_many_sub_accounts" | "not_credited" | "sub_account_refused" | "sub_accounts_unavailable" | "below_minimum_transfer" | "transfer_target" }>;

/** Fails on a refusal the switch above does not word, so a new one cannot go unsaid. */
function never(value: never): never {
  throw new Error(`Unhandled sub-account refusal: ${JSON.stringify(value)}`);
}

/** What a sub-account that asks to open another is told. */
export const OPEN_FROM_MAIN = "A sub-account cannot open another sub-account. Open it from your main account.";

/** One sentence for a refusal of a sub-account request. */
export function describeSubAccountReject(reject: SubAccountReject): string {
  switch (reject.kind) {
    case "sub_account_index": return `This sub-account was not opened. ${subAccountName(reject.expected)} is the next one you can open.`;
    case "too_many_sub_accounts": return "You already have ten sub-accounts, which is the most you can open.";
    case "not_credited": return "Your main account needs a deposit before you can open a sub-account.";
    // The engine refuses a sub-account's withdrawal and its opening of another with this one reason; the opening's own wording is the Accounts page's.
    case "sub_account_refused": return SUB_ACCOUNT_WITHDRAW_NOTE;
    case "sub_accounts_unavailable": return SUB_ACCOUNTS_UNAVAILABLE;
    case "below_minimum_transfer": return "This transfer was not made. The minimum transfer is 1 USDC.";
    case "transfer_target": return "This transfer was not made. Cash can be moved only between your own accounts, and not from an account to itself.";
    default: return never(reject);
  }
}

/**
 * What the node's HTTP refusals of a sub-account request say, or null for an error that is not one: it answers 501 while no
 * factory is recorded, 400 for a destination that is no account of the sender's owner, and 403 for a sub-account that opens another.
 */
export function describeSubAccountError(error: unknown): string | null {
  if (!(error instanceof EngineError)) return null;
  // The node uses 501 for other things too (a withdrawal without its checkpoint service): only this route's own answer is told as this.
  if (error.status === 501 && error.message === "sub-accounts are not available") return SUB_ACCOUNTS_UNAVAILABLE;
  if (error.status === 403 && error.message === "account has never been credited") return describeSubAccountReject({ kind: "not_credited" });
  if (error.status === 400 && error.message === "a transfer moves cash between two accounts of one owner") return describeSubAccountReject({ kind: "transfer_target" });
  if (error.status === 403 && error.message === "a sub-account cannot open sub-accounts") return OPEN_FROM_MAIN;
  return null;
}
