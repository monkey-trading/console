/** Tests for what the Notes page reads of the account in use: its own holding, and the owner's tier. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "@/lib/fixed";
import type { AccountModel } from "@/lib/models";
import { createMockNode, SIM_EPOCH_MS } from "@/lib/mock";
import { mockHistory } from "@/lib/mock/history";
import { initialState } from "@/lib/store/state";

import { selectHolder } from "./NotesPage";

const NOTES = { claim: fixedFromInt(1_000), accruedTo: 1, value: fixedFromInt(1_000), redeeming: 0n };
const OWNER: AccountModel = { balance: 0n, unfinalised: 0n, equity: 0n, margin: 0n, positions: [], orders: [], notes: NOTES, volume: { tier: 2 } as never };

describe("selectHolder", () => {
  it("shows an unfunded sub-account no holding of the owner's, and takes the owner's tier for it", () => {
    const node = createMockNode(SIM_EPOCH_MS);
    const base = initialState(node.client.marketViews(), node.client.houseView(), SIM_EPOCH_MS, mockHistory, "none");
    const state = { ...base, account: null, mainAccount: OWNER, subAccounts: { acting: "0x0000000000000000000000000000000000000011", owned: [], read: true } };
    const held = selectHolder(state);
    expect(held.account).toBeNull();
    expect(held.tierOf?.volume?.tier).toBe(2);
  });
});
