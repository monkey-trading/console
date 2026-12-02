/** Tests for what the vault's exit is judged by while a sub-account is in use: the wallet's own account, never the sub-account's. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "../fixed";
import { createMockNode, SIM_EPOCH_MS } from "../mock";
import { mockHistory } from "../mock/history";
import type { AccountModel } from "../models";
import { NO_SUB_ACCOUNTS } from "../sub-accounts";
import { holdsNow, mayHold, ownerView } from "./exit-state";
import { initialState } from "./state";

const SUB = "0x0000000000000000000000000000000000000011";
const EMPTY: AccountModel = { balance: 0n, unfinalised: 0n, equity: 0n, margin: 0n, positions: [], orders: [] };
const FUNDED: AccountModel = { ...EMPTY, balance: fixedFromInt(5_000), equity: fixedFromInt(5_000) };

function state(acting: string | null, account: AccountModel, mainAccount: AccountModel) {
  const node = createMockNode(SIM_EPOCH_MS);
  const base = initialState(node.client.marketViews(), node.client.houseView(), SIM_EPOCH_MS, mockHistory, "none");
  return { ...base, account, mainAccount, accountHistory: "read" as const, history: [], subAccounts: { ...NO_SUB_ACCOUNTS, acting, read: true } };
}

describe("ownerView", () => {
  it("is the state itself while the main account is in use", () => {
    const own = state(null, FUNDED, FUNDED);
    expect(ownerView(own)).toBe(own);
  });

  it("is the wallet's own account while a sub-account is in use, whatever the sub-account holds", () => {
    const owner = ownerView(state(SUB, EMPTY, FUNDED));
    expect(owner.account).toBe(FUNDED);
    expect(holdsNow(owner)).toBe(true);
  });

  it("reads the history as not yet arrived, so an owner whose main account holds nothing is not judged by an empty sub-account's history", () => {
    const owner = ownerView(state(SUB, FUNDED, EMPTY));
    expect(owner.accountHistory).toBe("waiting");
    expect(owner.history).toEqual([]);
    // The sub-account's cash is not the owner's to prove: the main account holds nothing.
    expect(holdsNow(owner)).toBe(false);
    expect(mayHold(owner, null)).toBe(false);
  });
});
