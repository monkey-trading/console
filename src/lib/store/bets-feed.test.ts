/** Tests for the bets page's reads: the questions decoded, read every second while the page is open, faster than the dashboard feeds' five, a server without them said calmly, and the account's latest bets from a history read of each kind. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fixedFromInt } from "../fixed";
import { BET_HISTORY_SHOWN, betHistoryFeed, betsFeed } from "./bets-feed";
import { setup } from "./live-fake";

const NOW = 1_800_000_000_000;
const VIEW = {
  now_ms: NOW, min_set_interval_ms: 5_000,
  underlyings: [{ market: 1, symbol: "BTC-USD", named: true, expiries: [{ kind: "daily" as const, expiry_ms: NOW + 60_000, cutoff_ms: NOW, settlement_window_start_ms: NOW, settlement_window_ms: 60_000, strikes: [{ market: 11, symbol: "BTC-USD-20270115-D-99000", strike: "99000", tradable: false, reason: "past_cutoff" as const }] }] }],
};

describe("the bets read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("holds the questions decoded, and reads them again every second while the page is open", async () => {
    const { client, store } = setup();
    client.binariesView = VIEW;
    store.houseStats.setOpen(true);
    const spec = betsFeed(store, "0xenclave");
    store.houseStats.follow(spec);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.houseStats.state(spec.key)).toMatchObject({ status: "ready", data: { nowMs: NOW, underlyings: [{ symbol: "BTC-USD", expiries: [{ strikes: [{ market: 11, strike: fixedFromInt(99_000), reason: "past_cutoff" }] }] }] } });
    await vi.advanceTimersByTimeAsync(3_010);
    expect(client.binariesReads).toBe(4);
  });

  it("reads a server without the route as not offering bets", async () => {
    const { store } = setup();
    store.houseStats.setOpen(true);
    const spec = betsFeed(store, null);
    store.houseStats.follow(spec);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.houseStats.state(spec.key)).toMatchObject({ status: "unavailable", data: null });
  });
});

describe("the bets history read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("reads the account's bought and sold bets and its payouts, a page of each kind, and holds them newest first", async () => {
    const { client, store } = setup();
    const filled = (cursor: string) => ({ type: "binary_filled" as const, account: "0xabc", market: 11, side: "buy" as const, qty: "1", price: "0.5", cash: "-0.5", held: "1", cursor, ts: 1 });
    const payout = (cursor: string) => ({ type: "binary_payout" as const, account: "0xabc", market: 11, qty: "1", payout: "1", cursor, ts: 2 });
    client.historyAnswer = (params) => ({ events: params.kind === "binary_filled" ? [filled("12:1"), filled("3:1")] : [payout("20:4")], next: null, retained_from_ms: null });
    store.houseStats.setOpen(true);
    const spec = betHistoryFeed(store, "0xABC");
    store.houseStats.follow(spec);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.historyReads).toEqual([{ address: "0xABC", kind: "binary_filled", limit: BET_HISTORY_SHOWN }, { address: "0xABC", kind: "binary_payout", limit: BET_HISTORY_SHOWN }]);
    expect(store.houseStats.state<{ cursor: string }[]>(spec.key).data?.map((e) => e.cursor)).toEqual(["20:4", "12:1", "3:1"]);
  });
});
