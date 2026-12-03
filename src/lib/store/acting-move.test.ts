/** Tests for what a move to another server, a change of wallet and the wallet app ending its session do with the sub-accounts' selection and keys. */

import { describe, expect, it } from "vitest";

import { NO_SUB_ACCOUNTS } from "../sub-accounts";
import { sessionKeyName } from "../engine/session-key-store";
import { settle } from "../engine/test-kit";
import { memoryStorage } from "../engine/wallet-kit";
import { mockHistory } from "../mock/history";
import { buy, open, rig, sub, walletOf } from "./acting-kit";
import { chooseAccount } from "./acting";
import { connectWallet } from "./actions";
import { moveToNode } from "./node-move";
import { keyScope } from "./session";
import { ConsoleStore } from "./store";
import { followWallet } from "./wallet-follow";
import { storedKeyChanged, walletLeft, walletSessionEnded } from "./wallet-session";

/** A store for the node the console moves to, which has read nothing yet. */
function successor(old: Awaited<ReturnType<typeof rig>>, storage?: ReturnType<typeof memoryStorage>) {
  const { node } = old;
  const start = node.client.state.now;
  const store = new ConsoleStore({ client: node.client, wallets: node.wallets, drive: (ms) => node.client.tick(ms), history: mockHistory, ...(storage === undefined ? {} : { persistence: storage }), initial: { markets: node.client.marketViews(), house: node.client.houseView(), startMs: start } });
  store.start(start); // the successor follows its server, whose version it reads
  return store;
}

describe("a move to another server", () => {
  it("carries the sub-account in use and its key in memory, so a browser that denies storage keeps both", async () => {
    const denied = { ...memoryStorage(), getItem: () => null, setItem: () => { throw new Error("denied"); }, removeItem: () => undefined };
    const old = await rig(2, 20_000, denied);
    chooseAccount(old.store, sub(0));
    await settle();
    await buy(old.store); // authorizes this browser for it
    const next = successor(old);
    await moveToNode(old.store, next);
    await settle();
    for (let i = 0; i < 3; i += 1) {
      await next.refresh(true);
      await settle();
    }
    expect(next.getSnapshot().subAccounts.acting).toBe(sub(0));
    expect(next.subKeys.live(sub(0), next.getSnapshot().now)).not.toBeNull();
    expect(await buy(next)).toBe(true); // no new signature: the carried key signs
  });

  it("says a late outcome of the old server only while the successor acts for the account it was for", async () => {
    const old = await rig(2, 20_000);
    chooseAccount(old.store, sub(0));
    await settle();
    const next = successor(old);
    await moveToNode(old.store, next);
    for (let i = 0; i < 3; i += 1) {
      await settle();
      await next.refresh(true);
    }
    expect(next.getSnapshot().subAccounts.acting).toBe(sub(0));
    old.store.notify("ticket", "A late refusal of an order of Sub-account 1.");
    expect(next.getSnapshot().notices.ticket?.text).toBe("A late refusal of an order of Sub-account 1.");
    chooseAccount(next, null);
    old.store.notify("orders", "A late refusal on the old server.");
    expect(next.getSnapshot().notices.orders).toBeUndefined();
  });

  it("drops a carried choice that the wallet's own list does not hold", async () => {
    const old = await rig(1, 20_000);
    old.store.patch({ subAccounts: { ...old.store.getSnapshot().subAccounts, acting: `0x${"55".repeat(20)}` } });
    const next = successor(old);
    await moveToNode(old.store, next);
    await settle();
    expect(next.getSnapshot().subAccounts.acting).toBeNull();
  });
});

describe("what a connection leaves in the browser", () => {
  it("is removed, the stored selection and keys, when a different wallet replaces it", async () => {
    const storage = memoryStorage();
    const old = await rig(2, 20_000, storage);
    chooseAccount(old.store, sub(0));
    await settle();
    await buy(old.store);
    const name = sessionKeyName(keyScope(old.store, walletOf(old.store), sub(0)));
    expect(storage.held.has(name)).toBe(true);
    await connectWallet(old.store, "walletconnect");
    await settle();
    expect(storage.held.has(name)).toBe(false);
    expect([...storage.held.keys()].filter((k) => k.startsWith("monkeytrading.account"))).toEqual([]);
  });

  it("is removed when the wallet app ends the WalletConnect session, keys this page load never took up included", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(0));
    await settle();
    await buy(first.store);
    chooseAccount(first.store, null);
    // A new page load: this store has taken up no sub-account key, and the wallet app now ends the session.
    const again = await open(first.node, storage);
    again.store.liveWallet = Object.assign(walletOf(again.store), { label: "WalletConnect" });
    const name = sessionKeyName(keyScope(again.store, walletOf(again.store), sub(0)));
    expect(storage.held.has(name)).toBe(true);
    walletSessionEnded(again.store, "topic");
    expect(storage.held.has(name)).toBe(false);
  });
});

describe("the wallet's own account change", () => {
  it("forgets the account left's stored selection and sub-account keys, as a different wallet's connection does", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(0));
    await settle();
    await buy(first.store);
    const name = sessionKeyName(keyScope(first.store, walletOf(first.store), sub(0)));
    expect(storage.held.has(name)).toBe(true);
    const wallet = walletOf(first.store);
    let change: (next: unknown) => void = () => undefined;
    Object.assign(wallet, { follow: (callbacks: { account: (next: unknown) => void }) => { change = callbacks.account; return () => undefined; } });
    followWallet(first.store, wallet, () => Promise.resolve(true));
    change(wallet);
    expect(storage.held.has(name)).toBe(false);
    expect([...storage.held.keys()].filter((k) => k.startsWith("monkeytrading.account"))).toEqual([]);
  });
});

describe("leaving a connection", () => {
  it("forgets the stored sub-account state when the wallet shares no account any more, even for keys this page load never took up", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(0));
    await settle();
    await buy(first.store);
    chooseAccount(first.store, null);
    const again = await open(first.node, storage);
    const name = sessionKeyName(keyScope(again.store, walletOf(again.store), sub(0)));
    expect(storage.held.has(name)).toBe(true);
    again.store.patch({ subAccounts: NO_SUB_ACCOUNTS }); // before any read of this connection has listed them
    walletLeft(again.store);
    expect(storage.held.has(name)).toBe(false);
  });

  it("forgets a selection a move carried but the successor had not settled, when the connection ends", async () => {
    const { store } = await rig();
    store.subKeys.selection = sub(0);
    walletLeft(store);
    expect(store.subKeys.selection).toBeNull();
  });
});

describe("the main key's death while a sub-account is in use", () => {
  it("drops the key alone and keeps the connection, where it would otherwise end it", async () => {
    const { store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    expect(store.sessionKey).not.toBeNull();
    store.patch({ sessionExpiresAt: 1, now: 2 }); // the clock passes the main key's expiry
    await settle();
    expect(store.getSnapshot().wallet).not.toBeNull();
    expect(store.sessionKey).toBeNull();
    chooseAccount(store, null);
    store.patch({ sessionExpiresAt: 1, now: 3 });
    await settle();
    expect(store.getSnapshot().wallet).toBeNull(); // with the main account in use, an expired key still ends the connection
  });
});

describe("what a move carries for the sub-account in use", () => {
  it("keeps the outcomes it carried through the restore of the account they belong to", async () => {
    const old = await rig(2, 20_000);
    chooseAccount(old.store, sub(0));
    await settle();
    old.store.notify("ticket", "The server did not respond. The request may still have been executed.");
    const next = successor(old);
    await moveToNode(old.store, next);
    for (let i = 0; i < 4; i += 1) {
      await settle();
      await next.refresh(true);
    }
    expect(next.getSnapshot().subAccounts.acting).toBe(sub(0));
    expect(next.getSnapshot().notices.ticket?.text).toContain("did not respond");
  });
});

describe("the main key's end seen in another tab while a sub-account is in use", () => {
  it("drops the key alone, as its own expiry would", async () => {
    const storage = memoryStorage();
    const { store } = await rig(2, 20_000, storage);
    chooseAccount(store, sub(0));
    await settle();
    const name = sessionKeyName(keyScope(store, walletOf(store), walletOf(store).address));
    storage.held.delete(name);
    storedKeyChanged(store, name);
    expect(store.getSnapshot().wallet).not.toBeNull();
    expect(store.sessionKey).toBeNull();
  });
});

describe("a reload after the main key expired", () => {
  it("does not end the connection when a sub-account is remembered for the wallet", async () => {
    const storage = memoryStorage();
    const first = await rig(2, 20_000, storage);
    chooseAccount(first.store, sub(0));
    await settle();
    await buy(first.store);
    // The main key's stored entry has passed its expiry; the sub-account's has not.
    const mainName = sessionKeyName(keyScope(first.store, walletOf(first.store)));
    const entry = JSON.parse(storage.held.get(mainName) ?? "{}") as { expiresAt: number };
    storage.held.set(mainName, JSON.stringify({ ...entry, expiresAt: 1 }));
    const again = await open(first.node, storage);
    expect(again.store.getSnapshot().wallet).not.toBeNull();
  });
});

describe("a late outcome during the restore", () => {
  it("is said once the successor has restored the account it belongs to", async () => {
    const old = await rig(2, 20_000);
    chooseAccount(old.store, sub(0));
    await settle();
    const next = successor(old);
    await moveToNode(old.store, next);
    // The successor has not restored the sub-account yet when the old server's late outcome lands.
    expect(next.getSnapshot().subAccounts.acting).toBeNull();
    old.store.notify("positions", "Nothing was closed: no price is available.");
    expect(next.getSnapshot().notices.positions).toBeUndefined();
    for (let i = 0; i < 4; i += 1) {
      await settle();
      await next.refresh(true);
    }
    expect(next.getSnapshot().subAccounts.acting).toBe(sub(0));
    expect(next.getSnapshot().notices.positions?.text).toBe("Nothing was closed: no price is available.");
  });
});
