/** Tests for the quotes the store keeps while a sub-account is in use: the executable quotes follow the account the terminal acts for. */

import { describe, expect, it } from "vitest";

import type { ClientEvent } from "../engine/client";
import type { MarketQuote } from "../engine/types";
import { applyFeedEvent, quoteSyncKey } from "./funds";
import { initialState } from "./state";
import { SIM_EPOCH_MS, createMockNode } from "../mock";
import { mockHistory } from "../mock/history";

const MAIN = "0xabc0000000000000000000000000000000000001";
const SUB = "0x0000000000000000000000000000000000000011";

function state(acting: string | null) {
  const node = createMockNode(SIM_EPOCH_MS);
  const base = initialState(node.client.marketViews(), node.client.houseView(), SIM_EPOCH_MS, mockHistory, "none");
  return { ...base, wallet: { address: MAIN, label: "Wallet" }, quoted: [1], subAccounts: { acting, owned: [{ index: 0, account: SUB }], read: true } };
}
const quote = (account: string): ClientEvent => ({ type: "quote", quote: { account, market: 1 } as unknown as MarketQuote });

describe("quotes for the account in use", () => {
  it("keeps a quote for the sub-account in use and drops one for the main account", () => {
    expect(applyFeedEvent(state(SUB), quote(SUB))?.quotes).toHaveProperty("1");
    expect(applyFeedEvent(state(SUB), quote(MAIN))).toBeNull();
  });

  it("keeps a quote for the main account and drops a sub-account's while the main account is in use", () => {
    expect(applyFeedEvent(state(null), quote(MAIN))?.quotes).toHaveProperty("1");
    expect(applyFeedEvent(state(null), quote(SUB))).toBeNull();
  });

  it("asks for quotes again when the account in use changes", () => {
    expect(quoteSyncKey(state(SUB))).not.toBe(quoteSyncKey(state(null)));
  });
});
