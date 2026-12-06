/** Tests for what the page's reads say an account holds, for the exit proof the console keeps: senior notes and bets count, as a balance and a position do. */

import { describe, expect, it } from "vitest";

import type { BetHolding } from "../bets";
import type { AccountModel } from "../models";
import { fixedFromInt } from "../fixed";
import { holdsNow, mayHold } from "./exit-state";

const BARE: AccountModel = { balance: 0n, unfinalised: 0n, equity: 0n, margin: 0n, positions: [], orders: [] };
const NOTES = { claim: fixedFromInt(400), accruedTo: 1, value: fixedFromInt(400), redeeming: 0n };
// One Yes contract, which the vault's exit pays at its question's mid.
const BET: BetHolding = { market: 11, underlying: "BTC-USD", strike: fixedFromInt(99_000), expiryMs: 9_000, side: "yes", contracts: fixedFromInt(1), paidPerContract: fixedFromInt(1) / 2n, sellBack: fixedFromInt(1) / 2n, payoutIfWins: fixedFromInt(1) };
const read = (account: AccountModel | null) => ({ account, queue: [], authorizations: [], history: [], approvals: [] });

describe("what an account holds for the exit proof", () => {
  it("counts senior notes as something held, though the account has no balance, position or withdrawal", () => {
    expect(holdsNow(read(BARE))).toBe(false);
    expect(holdsNow(read({ ...BARE, notes: NOTES }))).toBe(true);
    expect(mayHold(read({ ...BARE, notes: NOTES }), null)).toBe(true);
    expect(mayHold(read(BARE), null)).toBe(false);
  });

  it("counts a bet as something held, though the account has no balance, position or withdrawal", () => {
    expect(holdsNow(read({ ...BARE, binaries: [BET] }))).toBe(true);
    expect(mayHold(read({ ...BARE, binaries: [BET] }), null)).toBe(true);
  });
});
