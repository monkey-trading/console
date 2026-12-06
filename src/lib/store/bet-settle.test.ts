/** Tests for a held bet's settlement on the stream: its payout is a history row that no event of the command names, so the account is read again with its history. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { settle } from "../engine/test-kit";
import type { EngineEvent } from "../engine/event-types";
import type { StreamMessage } from "../engine/types";
import { ACCOUNT, setup } from "./live-fake";

const SUB = "0x00000000000000000000000000000000000000bb";
const settled = (market: number): EngineEvent => ({ type: "binary_settled", market, strike: "99000", expiry_ms: 9_000, average: "100000", yes: true, void: false, holders: 1, paid: "2", payouts_root: `0x${"11".repeat(32)}` });
const prices = (seq: number, events: EngineEvent[]): StreamMessage => ({ offset: `${seq}:0`, type: "command", seq, ts: seq, cmd: { type: "prices", market: 1, quotes: [] }, events });
const deposit = (seq: number, events: EngineEvent[]): StreamMessage => ({ ...prices(seq, events), cmd: { type: "deposit" } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A started store with the account connected and read once, holding two Yes contracts of question 11. */
async function holding() {
  const made = setup();
  made.client.credited = true;
  made.client.heldBinaries = { "11": { symbol: "BTC-USD-20261029-D-99000", strike: "99000", expiry_ms: 9_000, side: "yes", contracts: "2", paid_per_contract: "0.5", sell_back: "1.2", payout_if_wins: "2" } };
  made.store.start(0);
  await settle();
  made.store.setWallet({ address: ACCOUNT, label: "test" });
  await made.store.refresh(true);
  await settle();
  return made;
}

describe("a held bet's settlement", () => {
  it("reads the account and its history again, though it comes in a price command and names no account", async () => {
    const { client, store } = await holding();
    expect(store.getSnapshot().account?.binaries?.map((h) => h.market)).toEqual([11]);
    const [accounts, histories] = [client.accountReads, client.historyReads.length];
    client.onMessage?.(prices(30, [settled(11)]));
    await settle();
    expect(client.accountReads).toBeGreaterThan(accounts);
    expect(client.historyReads.length).toBe(histories + 1);
  });

  it("reads the history again for a held bet's settlement whose frame comes after an account read that no longer holds it", async () => {
    const { client, store } = await holding();
    client.heldBinaries = undefined;
    await store.refresh(true);
    await settle();
    expect(store.getSnapshot().account?.binaries).toBeUndefined();
    const histories = client.historyReads.length;
    client.onMessage?.(prices(30, [settled(11)]));
    await settle();
    expect(client.historyReads.length).toBe(histories + 1);
  });

  it("reads the history again when the settlement comes with an event of another of the wallet's accounts", async () => {
    const { client, store } = await holding();
    // The wallet owns a sub-account, and the terminal acts for the main account.
    const real = client.account.bind(client);
    client.account = async () => ({ ...(await real()), sub_accounts: [{ index: 1, account: SUB }] });
    client.historyAnswer = () => ({ events: [{ type: "deposited", account: ACCOUNT, amount: "5", cursor: "2:0", ts: 2 }], next: null, retained_from_ms: null });
    await store.refresh(true);
    await settle();
    expect(store.getSnapshot().subAccounts.owned.map((owned) => owned.account)).toEqual([SUB]);
    const credited: EngineEvent = { type: "deposited", account: SUB, amount: "1" };
    const [accounts, histories] = [client.accountReads, client.historyReads.length];
    // The sub-account's deposit alone reads the accounts, but not the history of the one acted for.
    client.onMessage?.(deposit(30, [credited]));
    await settle();
    expect(client.accountReads).toBeGreaterThan(accounts);
    expect(client.historyReads.length).toBe(histories);
    // A held bet that settles in the same command is read with the history.
    client.onMessage?.(deposit(31, [settled(11), credited]));
    await settle();
    expect(client.historyReads.length).toBe(histories + 1);
  });

  it("reads nothing for a settlement of a question the account has not held", async () => {
    const { client } = await holding();
    const [accounts, histories] = [client.accountReads, client.historyReads.length];
    client.onMessage?.(prices(30, [settled(12)]));
    await settle();
    expect([client.accountReads, client.historyReads.length]).toEqual([accounts, histories]);
  });
});
