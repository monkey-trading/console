/** Tests for what the node's refusals of a sub-account request say, one sentence each. */

import { describe, expect, it } from "vitest";

import { describeReject } from "./messages";
import { SUB_ACCOUNT_WITHDRAW_NOTE, SUB_ACCOUNTS_UNAVAILABLE } from "./sub-accounts";
import { describeSubAccountReject } from "./sub-account-words";

describe("describeSubAccountReject", () => {
  it.each([
    [{ kind: "sub_account_index", expected: 2 } as const, "This sub-account was not opened. Sub-account 3 is the next one you can open."],
    [{ kind: "too_many_sub_accounts", max: 10 } as const, "You already have ten sub-accounts, which is the most you can open."],
    [{ kind: "not_credited" } as const, "Your main account needs a deposit before you can open a sub-account."],
    [{ kind: "sub_accounts_unavailable" } as const, SUB_ACCOUNTS_UNAVAILABLE],
    [{ kind: "below_minimum_transfer", minimum: "1" } as const, "This transfer was not made. The minimum transfer is 1 USDC."],
    [{ kind: "transfer_target" } as const, "This transfer was not made. Cash can be moved only between your own accounts, and not from an account to itself."],
  ])("words %j in a sentence that says what happened and what to do", (reason, text) => {
    expect(describeSubAccountReject(reason)).toBe(text);
    expect(describeReject(reason)).toBe(text);
  });

  it("words the refusal both a sub-account's withdrawal and its opening of another raise as the withdrawal, which is where a trader meets it", () => {
    expect(describeReject({ kind: "sub_account_refused" })).toBe(SUB_ACCOUNT_WITHDRAW_NOTE);
  });
});
