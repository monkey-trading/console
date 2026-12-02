/** Tests for what a move to another server, a change of wallet and the wallet app ending its session do with the sub-accounts' selection and keys. */

import { describe, expect, it } from "vitest";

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
import { walletSessionEnded } from "./wallet-session";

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
    await next.refresh(true);
    await settle();
    await next.refresh(true);
    expect(next.getSnapshot().subAccounts.acting).toBe(sub(0));
    expect(next.subKeys.live(sub(0), next.getSnapshot().now)).not.toBeNull();
    expect(await buy(next)).toBe(true); // no new signature: the carried key signs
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
