/** Tests for trading from a sub-account beyond a single order: Cancel all, Close all, levels, the P&L ledger, and what a request that fails after a switch says. */

import { describe, expect, it, vi } from "vitest";

import { EngineError } from "../engine/client";
import { settle } from "../engine/test-kit";
import { fixedFromInt } from "../fixed";
import { NO_LEVELS } from "../levels";
import { DEMO_ADDRESS } from "../mock/demo";
import { buy, open, openWatching, rig, sub } from "./acting-kit";
import { loadAccount } from "./account";
import { chooseAccount } from "./acting";
import { placeOrder } from "./actions";
import { cancelAll, closeAll } from "./batch-actions";
import { setPositionLevels } from "./level-actions";

const mark = (store: Awaited<ReturnType<typeof rig>>["store"]) => store.getSnapshot().markets.find((m) => m.id === 1)?.mark ?? 0n;

/** A rig acting for Sub-account 1 with its browser authorized and one position held there. */
async function holding() {
  const made = await rig();
  chooseAccount(made.store, sub(0));
  await settle();
  await buy(made.store);
  await buy(made.store);
  await settle();
  return made;
}

describe("a sub-account's batches and levels", () => {
  it("cancels the sub-account's working orders with Cancel all and leaves the main account's", async () => {
    const { node, store } = await holding();
    const limit = (price: string) => ({ market: 1, side: "buy" as const, qty: fixedFromInt(1) / 100n, reduceOnly: false, kind: { kind: "limit" as const, price: fixedFromInt(Number(price)) } });
    expect(await placeOrder(store, limit("20000"))).toBe(true);
    const mainOrder = await node.client.placeOrder({ account: store.getSnapshot().wallet?.address ?? "", client_id: 9, market: 1, side: "buy", qty: "0.01", kind: { kind: "limit", price: "20000" }, auth: { nonce: node.client.state.account(store.getSnapshot().wallet?.address ?? "").nextNonce, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });
    expect(JSON.stringify(mainOrder.events)).not.toContain("rejected");
    await settle();
    await cancelAll(store);
    expect(node.client.state.account(sub(0)).orders.size).toBe(0);
    expect(node.client.state.account(store.getSnapshot().wallet?.address ?? "").orders.size).toBe(1);
  });

  it("closes the sub-account's position with Close all", async () => {
    const { node, store } = await holding();
    await closeAll(store, [{ market: 1, quoted: mark(store) }], 50);
    expect(node.client.state.account(sub(0)).positions.size).toBe(0);
  });

  it("sets a take profit and stop loss on the sub-account's position, signed for it", async () => {
    const { node, store } = await holding();
    const held = node.client.state.account(sub(0)).positions.get(1);
    const entry = held?.entry ?? mark(store);
    expect(await setPositionLevels(store, 1, { ...NO_LEVELS, takeProfit: entry + entry / 10n, stopLoss: entry - entry / 10n })).toBe(true);
    expect(node.client.state.account(sub(0)).levels.has(1)).toBe(true);
    expect(node.client.state.account(store.getSnapshot().wallet?.address ?? "").levels.size).toBe(0);
  });

  it("reports a save as saved only while the account it was for is in use, so no other account shows its confirmation", async () => {
    const { node, store } = await holding();
    const held = node.client.state.account(sub(0)).positions.get(1);
    const entry = held?.entry ?? mark(store);
    const real = node.client.setPositionLevels.bind(node.client);
    let release: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    node.client.setPositionLevels = async (request) => { await wait; return real(request); };
    const saving = setPositionLevels(store, 1, { ...NO_LEVELS, takeProfit: entry + entry / 10n });
    await settle();
    chooseAccount(store, sub(1));
    await settle();
    release();
    expect(await saving).toBe(false);
    expect(node.client.state.account(sub(0)).levels.has(1)).toBe(true); // it was taken, for the account it was sent for
  });

  it("reads the sub-account's history for the P&L ledger and starts again on a switch", async () => {
    const { node, store } = await holding();
    const history = vi.spyOn(node.client, "history");
    const close = store.ledger.open(sub(0));
    await settle();
    expect(history.mock.calls.every(([address]) => address === sub(0))).toBe(true);
    expect(history).toHaveBeenCalled();
    close();
    chooseAccount(store, null);
    expect(store.getSnapshot().ledger.status).toBe("idle");
  });
});

describe("a request that fails after a switch", () => {
  it.each([
    ["a 429", new EngineError(429, "slow down")],
    ["a failure with no answer", new EngineError(0, "The server did not respond.")],
  ])("says nothing of %s on the screen of the account switched to, and keeps the other account's key", async (_, failure) => {
    const { node, store } = await holding();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    node.client.placeOrder = async () => { await held; throw failure; };
    const sent = buy(store);
    await settle();
    chooseAccount(store, null);
    await settle();
    release();
    expect(await sent).toBe(false);
    expect(store.getSnapshot().notices.ticket).toBeUndefined();
    expect(store.subKeys.accounts()).toEqual([sub(0)]);
  });
});

describe("a key registration that is refused after a switch", () => {
  it("is the refusal of the account it was for: the account switched to still registers its own key", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.registerSessionKey.bind(node.client);
    node.client.registerSessionKey = async (request) => {
      if (request.account.toLowerCase() !== sub(0)) return real(request);
      await held;
      return { seq: 1, events: [{ type: "session_key_rejected", account: request.account, session_key: request.session_key, reason: { kind: "too_many_session_keys", max: 10 } }] };
    };
    const first = buy(store); // asks for the first sub-account's key, which the node will refuse
    await settle();
    chooseAccount(store, sub(1));
    await settle();
    release();
    await first;
    expect(store.getSnapshot().sessionRefusal).toBeNull();
    expect(await buy(store)).toBe(false); // authorizes Sub-account 2 with a key of its own
    expect(node.client.state.sessionKeys.get(sub(1))?.size).toBe(1);
  });
});

describe("a change of account", () => {
  it("clears what is about the account in use and keeps the wallet's own notices", async () => {
    const { store } = await rig();
    store.notify("ticket", "refused");
    store.notify("bet", "A bet refused.");
    store.notify("betHoldings", "A sale back refused.");
    store.notify("account", "In Sub-account 2: Order 7 could not be filled, so it has been cancelled.");
    store.notify("deposit", "A deposit failed.");
    store.notify("exit", "An exit step failed.");
    chooseAccount(store, sub(0));
    expect(Object.keys(store.getSnapshot().notices).sort()).toEqual(["account", "deposit", "exit"]);
  });
});

describe("a login that lands after a switch", () => {
  it("says its confirmation only while its account is in use, and names that account", async () => {
    const { node, store } = await rig();
    chooseAccount(store, sub(0));
    await settle();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.registerSessionKey.bind(node.client);
    node.client.registerSessionKey = async (request) => { await held; return real(request); };
    const first = buy(store);
    await settle();
    chooseAccount(store, sub(1));
    await settle();
    release();
    await first;
    expect(store.getSnapshot().notices.ticket).toBeUndefined();
    expect(store.subKeys.accounts()).toEqual([sub(0)]); // the key was registered for the account it was for
  });
});

describe("where no switcher shows a selection", () => {
  it("does not restore the remembered sub-account for a read-only account", async () => {
    const first = await rig();
    chooseAccount(first.store, sub(0));
    const watching = await openWatching(first.node, first.storage, DEMO_ADDRESS);
    expect(watching.getSnapshot().subAccounts.acting).toBeNull();
    expect(watching.getSnapshot().account?.balance).toBe(fixedFromInt(80_000));
  });

  it("holds a restore until the server is known to run V98", async () => {
    const first = await rig();
    chooseAccount(first.store, sub(0));
    const { store } = await open(first.node, first.storage);
    // Before the version is known, a read settles on the main account and leaves the restore for the next read.
    store.patch({ protocolVersion: null, subAccounts: { acting: null, owned: [], read: false } });
    await loadAccount(store, true);
    expect(store.getSnapshot().subAccounts.acting).toBeNull();
    expect(store.getSnapshot().subAccounts.read).toBe(false);
    store.patch({ protocolVersion: 98 });
    await loadAccount(store, true);
    expect(store.getSnapshot().subAccounts.acting).toBe(sub(0));
  });
});

describe("a read that fails after a switch", () => {
  it("says nothing on the account switched to", async () => {
    const { node, store } = await holding();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = node.client.history.bind(node.client);
    node.client.history = async (address, params) => {
      if (address === sub(0)) { await held; throw new EngineError(500, "boom"); }
      return real(address, params);
    };
    const reading = loadAccount(store, true);
    await settle();
    chooseAccount(store, null);
    await settle();
    release();
    await reading;
    expect(store.getSnapshot().notices.accountRead).toBeUndefined();
  });
});

describe("a first read with a remembered choice", () => {
  it("waits once for the server's version, so the main account is not shown for a moment first, and never holds the account for good", async () => {
    const first = await rig();
    chooseAccount(first.store, sub(0));
    const { store } = await open(first.node, first.storage);
    store.patch({ protocolVersion: null, accountRead: false, subAccounts: { acting: null, owned: [], read: false } });
    store.subKeys.deferred = false;
    await loadAccount(store, true);
    expect(store.getSnapshot().accountRead).toBe(false);
    await loadAccount(store, true); // the version is still unknown: this read goes ahead on the main account
    expect(store.getSnapshot()).toMatchObject({ accountRead: true, subAccounts: { acting: null, read: false } });
  });
});
