/** What the node's refusals of opening a sub-account and of moving cash between accounts say, in the console's words. */

import type { Reject } from "./engine/types";
import { SUB_ACCOUNT_WITHDRAW_NOTE, SUB_ACCOUNTS_UNAVAILABLE, subAccountName } from "./sub-accounts";

/** The refusals only the sub-account requests raise. */
export type SubAccountReject = Extract<Reject, { kind: "sub_account_index" | "too_many_sub_accounts" | "not_credited" | "sub_account_refused" | "sub_accounts_unavailable" | "below_minimum_transfer" | "transfer_target" }>;

/** Fails on a refusal the switch above does not word, so a new one cannot go unsaid. */
function never(value: never): never {
  throw new Error(`Unhandled sub-account refusal: ${JSON.stringify(value)}`);
}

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
