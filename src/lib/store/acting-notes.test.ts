/** Tests for the senior notes while a sub-account is in use: the owner's wallet signs for the account in use, which holds the notes. */

import { describe, expect, it } from "vitest";

import { settle } from "../engine/test-kit";
import { fixedFromInt } from "../fixed";
import { chooseAccount } from "./acting";
import { redeemNotes, subscribeNotes } from "./notes-actions";
import { rig, sub } from "./acting-kit";

describe("senior notes for a sub-account", () => {
  it("subscribes from the sub-account's cash, and redeems from its own claim", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    expect(await subscribeNotes(store, fixedFromInt(100))).toBe(true);
    const held = node.client.state.notes.holdings;
    expect(held.get(sub(0))?.claim).toBe(fixedFromInt(100));
    expect(held.has(store.getSnapshot().wallet?.address.toLowerCase() ?? "")).toBe(false);
    expect(await redeemNotes(store, fixedFromInt(40), false)).toBe(true);
    expect(held.get(sub(0))?.redeeming).toBe(fixedFromInt(40));
  });
});
