/** Tests for the account the terminal acts for: the wallet's main account or one of its sub-accounts, chosen in the top bar and remembered by the browser. */

import { describe, expect, it, vi } from "vitest";

import { settle } from "../engine/test-kit";
import { memoryStorage } from "../engine/wallet-kit";
import { fixedFromInt } from "../fixed";
import { actingAddress, NO_SUB_ACCOUNTS, SUB_ACCOUNT_WITHDRAW_NOTE } from "../sub-accounts";
import { DEMO_ADDRESS } from "../mock/demo";
import { SIG, MAIN, buy, open, rig, sub, walletOf } from "./acting-kit";
import { loadAccount } from "./account";
import { cancelOrder, disconnectWallet, withdraw } from "./actions";
import { chooseAccount, ownedFrom } from "./acting";

describe("the wallet's accounts", () => {
  it("lists the sub-accounts the wallet's own account names, and acts for the main account at first", async () => {
    const { store } = await rig();
    expect(store.getSnapshot().subAccounts).toMatchObject({ acting: null, read: true, owned: [{ index: 0, account: sub(0) }, { index: 1, account: sub(1) }] });
    expect(actingAddress(store.getSnapshot())).toBe(DEMO_ADDRESS);
  });

  it("lists none for a wallet that has opened none", async () => {
    const { store } = await rig(0);
    expect(store.getSnapshot().subAccounts.owned).toEqual([]);
  });
});

describe("choosing an account", () => {
  it("reads the chosen account's figures and none of the main account's, and goes back", async () => {
    const { store } = await rig();
    const main = store.getSnapshot().account;
    chooseAccount(store, sub(0));
    expect(store.getSnapshot().account).toBeNull();
    await settle();
    const chosen = store.getSnapshot();
    expect(chosen.subAccounts.acting).toBe(sub(0));
    expect(chosen.account?.balance).toBe(fixedFromInt(20_000));
    expect(chosen.account?.positions).toEqual([]);
    chooseAccount(store, null);
    await settle();
    expect(store.getSnapshot().account?.balance).toBe(main?.balance);
  });

  it("shows a sub-account no cash has reached as an empty account, and keeps the owner's eligibility", async () => {
    const { store } = await rig();
    chooseAccount(store, sub(1));
    await settle();
    expect(store.getSnapshot()).toMatchObject({ account: null, eligibility: "professional", accountRead: true });
  });

  it("ignores an account the wallet does not own", async () => {
    const { store } = await rig();
    chooseAccount(store, `0x${"12".repeat(20)}`);
    expect(store.getSnapshot().subAccounts.acting).toBeNull();
  });

  it("drops the other account's notices and keeps the node's", async () => {
    const { store } = await rig();
    store.notify("ticket", "refused");
    store.notify("node", "kept");
    chooseAccount(store, sub(0));
    expect(Object.keys(store.getSnapshot().notices)).toEqual(["node"]);
  });
});

describe("trading for a sub-account", () => {
  it("asks for one wallet signature the first time, names the account, then trades for it alone", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    const wallet = walletOf(store);
    const signed = vi.spyOn(wallet, "sign");
    expect(await buy(store)).toBe(false);
    expect(signed).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().notices.ticket?.text).toBe("This browser is now authorized to trade on Sub-account 1. Please submit your request again.");
    expect(node.client.state.sessionKeys.get(sub(0))?.size).toBe(1);
    expect(node.client.state.sessionKeys.get(MAIN)?.size).toBeGreaterThan(0); // the main key stays the main account's
    expect(await buy(store)).toBe(true);
    expect(signed).toHaveBeenCalledTimes(1); // the key signs from here on, with no prompt
    await settle();
    expect(store.getSnapshot().account?.positions.map((p) => p.market)).toEqual([1]);
    expect(node.client.state.account(sub(0)).positions.size).toBe(1);
    expect(node.client.state.account(DEMO_ADDRESS).positions.size).toBe(0);
  });

  it("cancels only the sub-account's own orders: the main account's order is not found there", async () => {
    const { node, store } = await rig();
    const rest = (account: string, nonce: number) => node.client.placeOrder({ account, client_id: 1, market: 1, side: "buy", qty: "0.01", kind: { kind: "limit", price: "20000" }, auth: { nonce, expires_at: node.client.state.now + 60_000, signature: SIG } });
    const placed = await rest(DEMO_ADDRESS, node.client.state.account(DEMO_ADDRESS).nextNonce);
    const mainOrder = [...node.client.state.account(DEMO_ADDRESS).orders.keys()][0];
    expect(JSON.stringify(placed.events)).not.toContain("rejected");
    chooseAccount(store, sub(0));
    await settle();
    await buy(store); // the first request authorizes this browser for the sub-account
    await cancelOrder(store, mainOrder ?? -1);
    expect(store.getSnapshot().notices.orders?.text).toMatch(/no longer working/);
    expect([...node.client.state.account(DEMO_ADDRESS).orders.keys()]).toEqual([mainOrder]);
  });

  it("holds each sub-account's key apart, and a switch back to the main account trades with the main key", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    await buy(store);
    chooseAccount(store, null);
    await settle();
    const wallet = walletOf(store);
    const signed = vi.spyOn(wallet, "sign");
    expect(await buy(store)).toBe(true);
    expect(signed).not.toHaveBeenCalled();
    expect(node.client.state.account(DEMO_ADDRESS).positions.has(1)).toBe(true);
  });
});

describe("withdrawing", () => {
  it("is refused for a sub-account in the console's own words, with nothing sent", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    const before = node.client.headSeq;
    expect(await withdraw(store, fixedFromInt(100))).toBe(false);
    expect(store.getSnapshot().notices.withdraw?.text).toBe(SUB_ACCOUNT_WITHDRAW_NOTE);
    expect(node.client.headSeq).toBe(before);
  });
});

describe("the remembered selection", () => {
  it("is restored on the next connect once the wallet's account lists it", async () => {
    const first = await rig();
    chooseAccount(first.store, sub(1));
    const again = await rig(2, 20_000, first.storage);
    expect(again.store.getSnapshot().subAccounts.acting).toBe(sub(1));
    expect(actingAddress(again.store.getSnapshot())).toBe(sub(1));
  });

  it("falls back to the main account, and forgets the choice, when the sub-account no longer exists", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(1));
    const again = await rig(1, 20_000, storage);
    expect(again.store.getSnapshot().subAccounts.acting).toBeNull();
    expect([...storage.held.keys()].filter((k) => k.startsWith("monkeytrading.account."))).toEqual([]);
  });

  it("falls back to the main account when storage cannot be read or written", async () => {
    const storage = memoryStorage();
    const denied = { ...storage, getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
    const { store } = await rig(2, 20_000, denied);
    expect(store.getSnapshot().subAccounts.acting).toBeNull();
    chooseAccount(store, sub(0));
    expect(store.getSnapshot().subAccounts.acting).toBe(sub(0));
  });

  it("ignores a stored value that is not an address", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(1));
    const names = [...storage.held.keys()].filter((k) => k.startsWith("monkeytrading.account."));
    expect(names).toHaveLength(1);
    // The entry the store reads, overwritten with something that is not an address.
    storage.held.set(names[0] ?? "", "not an address");
    const again = await rig(2, 20_000, storage);
    expect(again.store.getSnapshot().subAccounts.acting).toBeNull();
  });

  it("is forgotten when the user disconnects, and a reconnect starts in the main account", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(1));
    expect([...storage.held.keys()].some((k) => k.startsWith("monkeytrading.account."))).toBe(true);
    disconnectWallet(first.store);
    await settle();
    expect([...storage.held.keys()].filter((k) => k.startsWith("monkeytrading.account."))).toEqual([]);
    const again = await open(first.node, storage);
    expect(again.store.getSnapshot().subAccounts.acting).toBeNull();
  });

  it("is restored by a page load that reads the same wallet again", async () => {
    const first = await rig();
    chooseAccount(first.store, sub(1));
    const again = await open(first.node, first.storage);
    expect(again.store.getSnapshot().subAccounts.acting).toBe(sub(1));
  });
});

describe("a restored selection", () => {
  it("drops what was held for the main account before it takes the sub-account's place: quotes, activity and the not-read mark", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(0));
    // A page load whose first read has not run: what the main account held is still in the state.
    const { store } = await open(first.node, storage);
    store.patch({ subAccounts: NO_SUB_ACCOUNTS, quotes: { 1: { account: MAIN, market: 1 } as never }, feed: [{ id: 1, ts: 0, text: "a fill", account: MAIN }], accountRead: true });
    await loadAccount(store, true);
    const state = store.getSnapshot();
    expect(state.subAccounts.acting).toBe(sub(0));
    expect(state.quotes).toEqual({});
    expect(state.feed.filter((line) => line.account === MAIN)).toEqual([]);
    expect(state.mainAccount?.balance).toBe(fixedFromInt(80_000));
    expect(state.account?.balance).toBe(fixedFromInt(20_000));
  });

  it("marks the account as not read while a choice's read is on its way, so no screen takes it for an empty one", async () => {
    const { store } = await rig();
    chooseAccount(store, sub(0));
    expect(store.getSnapshot()).toMatchObject({ account: null, accountRead: false });
    await settle();
    expect(store.getSnapshot().accountRead).toBe(true);
  });

  it("keeps the main account's figures for Funding while a sub-account is in use", async () => {
    const { store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    expect(store.getSnapshot().account?.balance).toBe(fixedFromInt(20_000));
    expect(store.getSnapshot().mainAccount?.balance).toBe(fixedFromInt(80_000));
  });
});

describe("ownedFrom", () => {
  it("lists the sub-accounts in index order, lower case, and ignores an entry that is not an address and an index", () => {
    const A = "0x00000000000000000000000000000000000000AA";
    const B = "0x00000000000000000000000000000000000000bb";
    expect(ownedFrom([{ index: 2, account: B }, { index: 0, account: A }, { index: -1, account: A }, { index: 1, account: "0x12" }, { index: 1.5, account: A }])).toEqual([{ index: 0, account: A.toLowerCase() }, { index: 2, account: B }]);
    expect(ownedFrom(undefined)).toEqual([]);
  });
});

