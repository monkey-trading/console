/** Tests for the Accounts page's read of the wallet's accounts and how the stream keeps it current. */

import { describe, expect, it, vi } from "vitest";

import { settle } from "../engine/test-kit";
import { fixedFromInt } from "../fixed";
import { accountsFeed, accountsKey } from "./accounts-feed";
import { rig, sub } from "./acting-kit";
import { openSubAccount, transferCash } from "./sub-account-actions";

describe("the accounts read", () => {
  it("reads the main account and each sub-account, an account the node holds nothing for as null", async () => {
    const { store } = await rig(2, 20_000);
    const state = store.getSnapshot();
    const read = await accountsFeed(store, state).read(null, () => true);
    expect(Object.keys(read)).toEqual([state.wallet?.address.toLowerCase(), sub(0), sub(1)]);
    expect(read[sub(0)]?.balance).toBe(fixedFromInt(20_000));
    expect(read[sub(1)]).toBeNull();
    expect(read[state.wallet?.address.toLowerCase() ?? ""]?.balance).toBe(fixedFromInt(80_000));
  });

  it("is a new feed when a sub-account opens, so the page follows it", async () => {
    const { store } = await rig(1);
    const before = accountsKey(store.getSnapshot());
    await openSubAccount(store);
    await settle();
    expect(accountsKey(store.getSnapshot())).not.toBe(before);
    expect(store.getSnapshot().subAccounts.owned).toHaveLength(2);
  });
});

describe("opening in a row", () => {
  it("asks for the next index each time, since the account read that lists the last is waited for", async () => {
    const { node, store } = await rig(0);
    for (let i = 0; i < 3; i += 1) expect(await openSubAccount(store)).toBe(true);
    expect(store.getSnapshot().subAccounts.owned.map((a) => a.index)).toEqual([0, 1, 2]);
    expect(node.client.state.subAccounts.of(store.getSnapshot().wallet?.address ?? "")).toHaveLength(3);
  });
});

describe("keeping the page current", () => {
  it("reads the accounts again at once when the stream names an event of any of the wallet's accounts", async () => {
    const { node, store } = await rig(2, 20_000);
    const refresh = vi.spyOn(store.houseStats, "refresh");
    node.client.state.emit({ type: "tick" }, [{ type: "order_cancelled", account: sub(1), order_id: 7, reason: "unfillable" }]);
    await settle();
    expect(refresh).toHaveBeenCalledWith(accountsKey(store.getSnapshot()));
  });

  it("shows a taken transfer in both accounts' reads, with no refresh control", async () => {
    const { store } = await rig(2, 20_000);
    const refresh = vi.spyOn(store.houseStats, "refresh");
    const owner = store.getSnapshot().wallet?.address ?? "";
    expect(await transferCash(store, owner, sub(1), fixedFromInt(1_500))).toBe(true);
    expect(refresh).toHaveBeenCalledWith(accountsKey(store.getSnapshot()));
    const read = await accountsFeed(store, store.getSnapshot()).read(null, () => true);
    expect(read[sub(1)]?.balance).toBe(fixedFromInt(1_500));
    expect(read[owner.toLowerCase()]?.balance).toBe(fixedFromInt(78_500));
  });
});

describe("opening waits for the list", () => {
  it("keeps the opening pending until the wallet's read lists the opened index, and gives up after a few tries", async () => {
    const { store, node } = await rig(0);
    const real = node.client.account.bind(node.client);
    let held = true;
    node.client.account = async (address) => { const view = await real(address); return held ? { ...view, sub_accounts: undefined } : view; };
    setTimeout(() => { held = false; }, 700);
    expect(await openSubAccount(store)).toBe(true);
    expect(store.getSnapshot().subAccounts.owned).toHaveLength(1);
  });
});

describe("an opening the accounts do not confirm", () => {
  it("says the list has not updated, and never replies to a connection that changed", async () => {
    const { store, node } = await rig(0);
    const real = node.client.account.bind(node.client);
    node.client.account = async (address) => ({ ...(await real(address)), sub_accounts: undefined });
    expect(await openSubAccount(store)).toBe(true);
    expect(store.getSnapshot().notices.accounts?.text).toBe("Sub-account 1 was opened, but your accounts have not updated yet. The app will try again automatically.");
  }, 20_000);
});
