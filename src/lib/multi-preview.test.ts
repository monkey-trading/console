import { describe, expect, it } from "vitest";

import type { MultiPreviewRequest, MultiPreviewWire } from "./engine/multi-types";
import { MultiPreviewFeed, REFRESH_MS, SETTLE_MS, type PreviewTimers } from "./multi-preview";

const REQUEST = (qty: string): MultiPreviewRequest => ({ account: "0xabc", legs: [{ market: 1, side: "buy", qty }, { market: 2, side: "sell", qty }], reduceOnly: false });
const wire = (equity: string): MultiPreviewWire => ({ seq: 1, account: "0xabc", reduce_only: false, legs: [], equity, initial_margin: "1", maintenance_margin: "1", refused: null });

/** Timers a test runs by hand. */
class Clock implements PreviewTimers {
  now = 0;
  private timers: { at: number; every: number | null; run: () => void; id: number }[] = [];
  private next = 1;
  setTimeout(run: () => void, ms: number) { const id = this.next++; this.timers.push({ at: this.now + ms, every: null, run, id }); return id; }
  setInterval(run: () => void, ms: number) { const id = this.next++; this.timers.push({ at: this.now + ms, every: ms, run, id }); return id; }
  clearTimeout(handle: unknown) { this.timers = this.timers.filter((t) => t.id !== handle); }
  clearInterval(handle: unknown) { this.clearTimeout(handle); }
  async pass(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers].sort((a, b) => a.at - b.at).find((t) => t.at <= end);
      if (due === undefined) break;
      this.now = due.at;
      if (due.every === null) this.timers = this.timers.filter((t) => t !== due); else due.at += due.every;
      due.run();
      await Promise.resolve();
      await Promise.resolve();
    }
    this.now = end;
  }
}

function setup() {
  const clock = new Clock();
  const asked: string[] = [];
  const pending: ((value: MultiPreviewWire) => void)[] = [];
  const feed = new MultiPreviewFeed((request) => { asked.push(request.legs[0]?.qty ?? ""); return new Promise((resolve) => pending.push(resolve)); }, clock);
  return { clock, feed, asked, pending };
}

describe("the basket's preview feed", () => {
  it("asks a moment after the legs change and holds the answer", async () => {
    const { clock, feed, pending } = setup();
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS);
    pending[0]?.(wire("10"));
    await clock.pass(0);
    expect(feed.answer).toMatchObject({ equity: "10" });
  });

  it("does not show an answer for earlier legs when the same legs return after none", async () => {
    const { clock, feed, pending } = setup();
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS);
    pending[0]?.(wire("10"));
    await clock.pass(0);
    expect(feed.answer).not.toBeNull();
    feed.follow(null);
    expect(feed.answer).toBeNull();
    feed.follow(REQUEST("1"));
    expect(feed.answer).toBeNull();
    await clock.pass(SETTLE_MS);
    pending[1]?.(wire("20"));
    await clock.pass(0);
    expect(feed.answer).toMatchObject({ equity: "20" });
  });

  it("gives no answer to a render for other legs before the feed has followed them", async () => {
    const { clock, feed, pending } = setup();
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS);
    pending[0]?.(wire("10"));
    await clock.pass(0);
    expect(feed.answerFor(REQUEST("1"))).toMatchObject({ equity: "10" });
    expect(feed.answerFor(REQUEST("2"))).toBeNull();
    expect(feed.answerFor(null)).toBeNull();
  });

  it("drops the answer at once for other legs, and an answer to the earlier legs that arrives late", async () => {
    const { clock, feed, pending } = setup();
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS);
    feed.follow(REQUEST("2"));
    pending[0]?.(wire("old"));
    await clock.pass(0);
    expect(feed.answer).toBeNull();
  });

  it("keeps the newest answer when an older read answers after it", async () => {
    const { clock, feed, pending } = setup();
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS + REFRESH_MS);
    expect(pending).toHaveLength(2);
    pending[1]?.(wire("102"));
    await clock.pass(0);
    pending[0]?.(wire("100"));
    await clock.pass(0);
    expect(feed.answer).toMatchObject({ equity: "102" });
  });

  it("reads again every few seconds while the legs stay the same, and asks nothing new for the same legs", async () => {
    const { clock, feed, asked } = setup();
    feed.follow(REQUEST("1"));
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS + 2 * REFRESH_MS);
    expect(asked).toHaveLength(3);
  });

  it("stops asking once closed", async () => {
    const { clock, feed, asked } = setup();
    feed.follow(REQUEST("1"));
    feed.close();
    await clock.pass(SETTLE_MS + REFRESH_MS);
    expect(asked).toEqual([]);
  });

  it("says failed when the server cannot answer", async () => {
    const clock = new Clock();
    const feed = new MultiPreviewFeed(() => Promise.reject(new Error("down")), clock);
    feed.follow(REQUEST("1"));
    await clock.pass(SETTLE_MS);
    await clock.pass(0);
    expect(feed.answer).toBe("failed");
  });
});
