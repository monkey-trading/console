/** Tests for a sub-account's session key: one per sub-account, found again by the next page load, ended alone when it dies, and forgotten with the connection. */

import { describe, expect, it, vi } from "vitest";

import { fixedFromInt } from "../fixed";
import { sessionKeySigner } from "../engine/session-key-class";
import { sessionKeyName } from "../engine/session-key-store";
import { settle } from "../engine/test-kit";
import { buy, open, rig, sub, walletOf } from "./acting-kit";
import { chooseAccount, noteSubKeysRevoked } from "./acting";
import { disconnectWallet, placeOrder } from "./actions";
import { replaceOldestKey } from "./key-slot";
import { actingKey, keyScope } from "./session";
import { storedKeyChanged } from "./wallet-session";

/** The rig acting for the first sub-account with its key registered, so the next request signs with it. */
async function authorized() {
  const made = await rig();
  chooseAccount(made.store, sub(0));
  await settle();
  await buy(made.store);
  return made;
}

describe("a sub-account's key", () => {
  it("is stored under the sub-account's own name, apart from the main account's", async () => {
    const { store, storage } = await authorized();
    const wallet = walletOf(store);
    expect(storage.held.has(sessionKeyName(keyScope(store, wallet, sub(0))))).toBe(true);
    expect(sessionKeyName(keyScope(store, wallet, sub(0)))).not.toBe(sessionKeyName(keyScope(store, wallet)));
  });

  it("is found again by the next page load with no signature", async () => {
    const first = await authorized();
    const again = await open(first.node, first.storage);
    // The remembered account is the acting one as the page loads.
    expect(again.store.getSnapshot().subAccounts.acting).toBe(sub(0));
    const signed = vi.spyOn(walletOf(again.store), "sign");
    expect(await buy(again.store)).toBe(true);
    expect(signed).not.toHaveBeenCalled();
  });

  it("ends alone when the node refuses it: the wallet stays connected and the request is asked for again", async () => {
    const { node, store } = await authorized();
    for (const key of node.client.state.sessionKeys.get(sub(0))?.values() ?? []) key.revoked = true;
    expect(await buy(store)).toBe(false);
    expect(store.getSnapshot().wallet).not.toBeNull();
    expect(store.getSnapshot().notices.ticket?.text).toBe("The trading session of this browser for Sub-account 1 has ended, so your request was not accepted. Submit it again to authorize this browser once more.");
    expect(store.subKeys.accounts()).toEqual([]);
    expect(store.sessionKey).not.toBeNull(); // the main account's key is untouched
    const signed = vi.spyOn(walletOf(store), "sign");
    expect(await buy(store)).toBe(false); // authorizes again
    expect(signed).toHaveBeenCalledTimes(1);
    expect(await buy(store)).toBe(true);
  });

  it("is registered for the account the login began for, and a switch mid-login starts no shared attempt for the other", async () => {
    const { node, store } = await rig();
    const wallet = walletOf(store);
    const real = wallet.sign.bind(wallet);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    vi.spyOn(wallet, "sign").mockImplementation(async (request) => {
      calls += 1;
      if (calls === 1) await held; // the first account's signature waits in the wallet
      return real(request);
    });
    chooseAccount(store, sub(0));
    await settle();
    const first = buy(store);
    await settle();
    chooseAccount(store, sub(1));
    await settle();
    expect(await buy(store)).toBe(false); // asks for its own signature, not the first's
    expect(calls).toBe(2);
    release();
    await first;
    expect(node.client.state.sessionKeys.get(sub(1))?.size).toBe(1);
    expect(node.client.state.sessionKeys.get(sub(0))?.size).toBe(1);
  });

  it("ends the key of the account the request was for when the refusal comes after a switch, and says nothing on the other account's screen", async () => {
    const { node, store, storage } = await authorized();
    const name = sessionKeyName(keyScope(store, walletOf(store), sub(0)));
    for (const key of node.client.state.sessionKeys.get(sub(0))?.values() ?? []) key.revoked = true;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.placeOrder.bind(node.client);
    node.client.placeOrder = async (request) => { await held; return real(request); };
    const sent = buy(store);
    await settle();
    chooseAccount(store, null); // the trader moves to the main account while the order is out
    await settle();
    release();
    expect(await sent).toBe(false);
    expect(store.subKeys.accounts()).toEqual([]);
    expect(storage.held.has(name)).toBe(false);
    expect(store.getSnapshot().notices.ticket).toBeUndefined();
    expect(store.sessionKey).not.toBeNull();
  });

  it("says nothing of an order the node refuses on the screen of another account the trader has switched to", async () => {
    const { node, store } = await authorized();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.placeOrder.bind(node.client);
    node.client.placeOrder = async (request) => { await held; return real(request); };
    const mark = store.getSnapshot().markets.find((m) => m.id === 1)?.mark ?? 0n;
    // Far more than the sub-account's cash holds up: the node refuses it for margin.
    const sent = placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(100), reduceOnly: false, kind: { kind: "market", quoted: mark, slippageBps: 50 } });
    await settle();
    chooseAccount(store, null);
    await settle();
    release();
    expect(await sent).toBe(false);
    expect(store.getSnapshot().notices.ticket).toBeUndefined();
  });

  it("leaves a newer key another tab stored when a refusal of the old one arrives", async () => {
    const { node, store, storage } = await authorized();
    const wallet = walletOf(store);
    const name = sessionKeyName(keyScope(store, wallet, sub(0)));
    for (const key of node.client.state.sessionKeys.get(sub(0))?.values() ?? []) key.revoked = true;
    const newer = sessionKeySigner().generate();
    storage.held.set(name, JSON.stringify({ privateKey: newer.exportPrivateKey(), address: newer.address, account: sub(0), chainId: 31337, vault: store.deps.client.deployment.vault.toLowerCase(), expiresAt: Date.now() + 3_600_000 }));
    await buy(store);
    expect(storage.held.has(name)).toBe(true);
  });

  it("frees the account's cap refusal when a stream message revokes one of its keys", async () => {
    const { node, store } = await authorized();
    store.patch({ sessionRefusal: { kind: "too_many_session_keys", max: 10 } });
    const key = [...(node.client.state.sessionKeys.get(sub(0))?.keys() ?? [])][0] ?? "";
    node.client.state.emit({ type: "revoke_session_key" }, [{ type: "session_key_revoked", account: sub(0), session_key: key }]);
    await settle();
    expect(store.getSnapshot().sessionRefusal).toBeNull();
  });

  it("is forgotten when a stream message revokes it", async () => {
    const { node, store } = await authorized();
    const key = [...(node.client.state.sessionKeys.get(sub(0))?.keys() ?? [])][0] ?? "";
    node.client.state.emit({ type: "revoke_session_key" }, [{ type: "session_key_revoked", account: sub(0), session_key: key }]);
    await settle();
    expect(store.subKeys.accounts()).toEqual([]);
  });

  it("is forgotten on Disconnect even when this page load never took it up", async () => {
    const first = await authorized();
    chooseAccount(first.store, null); // the key stays stored, and the next page load starts in the main account
    const { store, storage } = await open(first.node, first.storage);
    const name = sessionKeyName(keyScope(store, walletOf(store), sub(0)));
    expect(storage.held.has(name)).toBe(true);
    expect(store.subKeys.accounts()).toEqual([]);
    disconnectWallet(store);
    await settle();
    expect(storage.held.has(name)).toBe(false);
  });

  it("is forgotten with the connection, in memory and in storage", async () => {
    const { store, storage } = await authorized();
    const name = sessionKeyName(keyScope(store, walletOf(store), sub(0)));
    disconnectWallet(store);
    await settle();
    expect(store.subKeys.accounts()).toEqual([]);
    expect(storage.held.has(name)).toBe(false);
  });
});

describe("notices from the wallet's other accounts", () => {
  it("name a sub-account the terminal is not acting for", async () => {
    const { node, store } = await rig();
    node.client.state.emit({ type: "tick" }, [{ type: "order_cancelled", account: sub(1), order_id: 7, reason: "unfillable" }]);
    await settle();
    expect(store.getSnapshot().notices.account?.text).toBe("In Sub-account 2: Order 7 could not be filled, so it has been cancelled.");
  });

  it("say nothing of an account another wallet owns", async () => {
    const { node, store } = await rig();
    node.client.state.emit({ type: "tick" }, [{ type: "order_cancelled", account: `0x${"34".repeat(20)}`, order_id: 7, reason: "unfillable" }]);
    await settle();
    expect(store.getSnapshot().notices.account).toBeUndefined();
  });
});

describe("the key limit", () => {
  it("is cleared by one action that revokes the account's oldest key and registers this browser's, for a sub-account", async () => {
    const { node, store } = await authorized();
    // Nine other live keys of the sub-account, the oldest first, and this browser's own.
    const sig = `0x${"ab".repeat(65)}`;
    for (let i = 0; i < 9; i += 1) {
      node.client.state.now += 1_000;
      await node.client.registerSessionKey({ account: sub(0), session_key: `0x${String(i + 1).padStart(40, "0")}`, expires_at: node.client.state.now + 3_600_000, auth: { nonce: node.client.state.account(sub(0)).nextNonce, expires_at: node.client.state.now + 60_000, signature: sig } });
    }
    // This browser's key is dropped, as when its entry is gone, and the node refuses a new one at the limit.
    store.subKeys.drop(sub(0));
    store.patch({ sessionRefusal: { kind: "too_many_session_keys", max: 10 } });
    expect(await replaceOldestKey(store, "ticket")).toBe(true);
    expect(store.getSnapshot().sessionRefusal).toBeNull();
    const keys = node.client.state.sessionKeys.get(sub(0));
    expect([...(keys?.values() ?? [])].filter((k) => !k.revoked).length).toBeLessThanOrEqual(10);
    expect(store.subKeys.accounts()).toEqual([sub(0)]);
  });

  it("revokes the oldest key by the confirmed clock, though a frame no chain point confirmed has moved the shown one past its end", async () => {
    const { node, store } = await authorized();
    const sig = `0x${"ab".repeat(65)}`;
    const oldestEnds = node.client.state.now + 60_000; // live on the node's clock throughout
    for (let i = 0; i < 9; i += 1) {
      node.client.state.now += 1_000;
      await node.client.registerSessionKey({ account: sub(0), session_key: `0x${String(i + 1).padStart(40, "0")}`, expires_at: i === 0 ? oldestEnds : node.client.state.now + 3_600_000, auth: { nonce: node.client.state.account(sub(0)).nextNonce, expires_at: node.client.state.now + 60_000, signature: sig } });
    }
    store.subKeys.drop(sub(0));
    store.patch({ sessionRefusal: { kind: "too_many_session_keys", max: 10 } });
    Object.assign(store.deps.client, { confirmedMs: () => oldestEnds - 1 });
    store.patch({ now: oldestEnds });
    expect(await replaceOldestKey(store, "ticket")).toBe(true);
    const revoked = [...(node.client.state.sessionKeys.get(sub(0))?.entries() ?? [])].flatMap(([address, key]) => (key.revoked ? [address] : []));
    expect(revoked).toEqual([`0x${"1".padStart(40, "0")}`]);
  });
});

describe("another tab ending the sub-account's key", () => {
  it("ends this tab acting for it, as an ended main key does", async () => {
    const { store, storage } = await authorized();
    const name = sessionKeyName(keyScope(store, walletOf(store), sub(0)));
    storage.held.delete(name);
    storedKeyChanged(store, name);
    expect(store.getSnapshot().wallet).toBeNull();
  });
});

describe("a clock no chain point has confirmed", () => {
  /** The rig acting for the first sub-account, its key held in storage only, with the shown clock past the key's end and the confirmed one before it. */
  async function pastItsEnd() {
    const made = await authorized();
    const { store } = made;
    const expiresAt = store.subKeys.entries()[0]?.expiresAt ?? 0;
    chooseAccount(store, null);
    await settle();
    store.subKeys.drop(sub(0)); // as a page load that has not taken it up
    Object.assign(store.deps.client, { confirmedMs: () => expiresAt - 1 });
    store.patch({ now: expiresAt });
    return { ...made, name: sessionKeyName(keyScope(store, walletOf(store), sub(0))) };
  }

  it("takes a sub-account's stored key up, and removes nothing", async () => {
    const { store, storage, name } = await pastItsEnd();
    chooseAccount(store, sub(0));
    await settle();
    expect([storage.held.has(name), store.subKeys.accounts()]).toEqual([true, [sub(0)]]);
    expect(actingKey(store)).not.toBeNull(); // a request signs with it, with no prompt
  });

  it("keeps this tab acting for the sub-account when another tab writes its key", async () => {
    const { store, name } = await pastItsEnd();
    chooseAccount(store, sub(0));
    await settle();
    storedKeyChanged(store, name);
    expect(store.getSnapshot().wallet).not.toBeNull();
  });
});

describe("a revocation by another browser", () => {
  it("frees the cap refusal of the sub-account in use though this browser holds no key", async () => {
    const { store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    store.patch({ sessionRefusal: { kind: "too_many_session_keys", max: 10 } });
    noteSubKeysRevoked(store, [{ type: "session_key_revoked", account: sub(0), session_key: `0x${"77".repeat(20)}` }]);
    expect(store.getSnapshot().sessionRefusal).toBeNull();
  });
});

describe("replacing the oldest session", () => {
  it("holds the controls while the history is read, and ends if the account is switched meanwhile", async () => {
    const { node, store } = await authorized();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.history.bind(node.client);
    node.client.history = async (address, params) => { await held; return real(address, params); };
    const first = replaceOldestKey(store, "ticket");
    await settle();
    expect(store.getSnapshot().busy).toBe(true);
    expect(await replaceOldestKey(store, "ticket")).toBe(false); // a second press starts nothing
    store.patch({ busy: false });
    chooseAccount(store, sub(1));
    release();
    expect(await first).toBe(false);
    expect(store.subKeys.accounts()).toEqual([sub(0)]); // nothing was registered for the account switched to
  });
});
