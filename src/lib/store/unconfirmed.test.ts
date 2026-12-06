/**
 * Tests that nothing a chain point did not confirm stays on screen once the stream withdraws it, as a connection resumed at the live end
 * after a long interruption does: the figures come back from the signed reads, and the lines, notice and candles the messages made go.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineEvent } from "../engine/event-types";
import { settle } from "../engine/test-kit";
import type { EngineCommand, StreamMessage } from "../engine/types";
import { fixedFromWire } from "../fixed";
import { FEED_LIMIT } from "./feed";
import { ACCOUNT, BTC, setup } from "./live-fake";

const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);
const message = (seq: number, ts: number, cmd: EngineCommand, events: EngineEvent[] = []): StreamMessage => ({ offset: `${seq}:0`, type: "command", seq, ts, cmd, events });
const prices = (seq: number, ts: number, mids: [string, string]) =>
  message(seq, ts, { type: "prices", market: 1, quotes: [{ source: "a", mid: mids[0], ts }, { source: "b", mid: mids[1], ts }] });
const closedOut = (seq: number, ts: number) => message(seq, ts, { type: "tick" }, [{ type: "close_out", account: ACCOUNT, equity: "1", margin: "10" }]);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A live store whose first read landed at log seq 10, with its feed live and a connected wallet. */
async function started() {
  const made = setup();
  made.client.headSeq = 10;
  made.store.start(T0);
  await settle();
  made.store.setWallet({ address: ACCOUNT, label: "test" });
  made.client.listener?.({ type: "feed", status: "live", time: T0 });
  await settle();
  return made;
}

/** The connection drops, stays down past the resume window, and reopens at the live end, withdrawing `offsets` first. */
async function reopenedAtLiveEnd(made: Awaited<ReturnType<typeof started>>, offsets: string[], fromMs: number | null) {
  made.client.listener?.({ type: "feed", status: "stale" });
  await vi.advanceTimersByTimeAsync(61_000);
  made.client.listener?.({ type: "unconfirmed", offsets, fromMs });
  made.client.listener?.({ type: "feed", status: "live", time: T0 + 62_000 });
  await settle();
}

describe("a withdrawal of what no chain point confirmed", () => {
  it("shows the signed read's mark, not one a withdrawn frame after the confirmed offset moved, and no candle from it", async () => {
    const made = await started();
    const { client, store } = made;
    client.onMessage?.(prices(11, T0, ["100000", "100002"])); // confirmed: the book warms up
    client.onMessage?.(prices(12, T0 + 1_001, ["100010", "100020"])); // after the confirmed offset: moves the mark on screen
    expect(store.getSnapshot().markets[0]?.mark).toBe(fixedFromWire("100015"));
    // The signed read after reopening answers at seq 11, older than the withdrawn frame's 12.
    client.marketList = [{ ...BTC, mark: "100001" }];
    client.headSeq = 11;
    await reopenedAtLiveEnd(made, ["12:0"], T0 + 1_001);
    expect(store.getSnapshot().markets[0]?.mark).toBe(fixedFromWire("100001"));
    const highs = Object.values(store.getSnapshot().bars[1] ?? {}).flat().map((bar) => bar.high);
    expect(highs.every((high) => high < 100_010)).toBe(true);
  });

  it("takes away the activity line and the account notice the withdrawn message made, keeping a confirmed one's", async () => {
    const made = await started();
    const { client, store } = made;
    client.onMessage?.(closedOut(11, T0 + 1));
    client.onMessage?.(closedOut(12, T0 + 2));
    const lines = store.getSnapshot().feed.map((line) => line.offset);
    expect([lines, store.getSnapshot().notices.account?.offset]).toEqual([["12:0", "11:0"], "12:0"]);
    await reopenedAtLiveEnd(made, ["12:0"], T0 + 2);
    expect([store.getSnapshot().feed.map((line) => line.offset), store.getSnapshot().notices.account]).toEqual([["11:0"], undefined]);
  });

  it("shows again the confirmed lines that withdrawn lines pushed below the list's end, as a list that never showed them would", async () => {
    const made = await started();
    const { client, store } = made;
    for (let seq = 11; seq < 11 + FEED_LIMIT; seq += 1) client.onMessage?.(closedOut(seq, T0 + seq));
    const confirmed = store.getSnapshot().feed.map((line) => line.offset);
    const withdrawn = [0, 1, 2].map((i) => `${11 + FEED_LIMIT + i}:0`);
    for (const offset of withdrawn) client.onMessage?.(closedOut(Number(offset.split(":")[0]), T0 + 1_000));
    expect(store.getSnapshot().feed).toHaveLength(FEED_LIMIT);
    await reopenedAtLiveEnd(made, withdrawn, T0 + 1_000);
    expect(store.getSnapshot().feed.map((line) => line.offset)).toEqual(confirmed);
  });

  it("keeps the confirmed lines below the list's end however many unconfirmed lines push past them, and shows them again", async () => {
    const made = await started();
    const { client, store } = made;
    for (let seq = 11; seq < 11 + FEED_LIMIT; seq += 1) client.onMessage?.(closedOut(seq, T0 + seq));
    const confirmed = store.getSnapshot().feed.map((line) => line.offset);
    // Five messages no chain point has confirmed, each with a full list of lines: past what is kept below the end, all of them theirs.
    const withdrawn = [0, 1, 2, 3, 4].map((i) => `${11 + FEED_LIMIT + i}:0`);
    Object.assign(client, { unconfirmed: () => ({ offsets: withdrawn, fromMs: T0 + 1_000 }) });
    const event = closedOut(0, 0).events[0];
    if (event === undefined) throw new Error("no close-out event");
    for (const offset of withdrawn) client.onMessage?.(message(Number(offset.split(":")[0]), T0 + 1_000, { type: "tick" }, Array.from({ length: FEED_LIMIT }, () => event)));
    await reopenedAtLiveEnd(made, withdrawn, T0 + 1_000);
    expect(store.getSnapshot().feed.map((line) => line.offset)).toEqual(confirmed);
  });

  it("keeps the account notice of a confirmed message when only another is withdrawn", async () => {
    const made = await started();
    made.client.onMessage?.(closedOut(11, T0 + 1));
    await reopenedAtLiveEnd(made, ["13:0"], null);
    expect(made.store.getSnapshot().notices.account?.offset).toBe("11:0");
  });
});

describe("a connection that ends before a chain point", () => {
  it("takes the node clock back to the last confirmed frame's time, whatever an unconfirmed command moved it to", async () => {
    const made = await started();
    made.client.onMessage?.(message(11, T0 + 25_000, { type: "tick" })); // unconfirmed, up to its frame's time
    expect(made.store.getSnapshot().now).toBe(T0 + 25_000);
    made.client.listener?.({ type: "feed", status: "stale", time: T0 + 1_000 });
    expect(made.store.getSnapshot().now).toBe(T0 + 1_000);
  });

  it("drops a streamed mark from a high seq, so the signed read after it shows its own mark", async () => {
    const made = await started();
    const { client, store } = made;
    client.onMessage?.(prices(11, T0, ["100000", "100002"]));
    client.onMessage?.(prices(1_000_000, T0 + 1_001, ["100010", "100020"])); // unconfirmed, far past the log's head
    expect(store.getSnapshot().markets[0]?.mark).toBe(fixedFromWire("100015"));
    client.marketList = [{ ...BTC, mark: "100001" }];
    client.headSeq = 12;
    client.listener?.({ type: "feed", status: "stale", time: T0 });
    client.listener?.({ type: "feed", status: "live", time: T0 + 3_000 });
    await settle();
    expect(store.getSnapshot().markets[0]?.mark).toBe(fixedFromWire("100001"));
  });
});
