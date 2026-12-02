/** Tests for a market page's feeds: financing a server may not serve, and closing prices and correlations read one market at a time and no more than hourly. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineError } from "../engine/client";
import type { MarkPage } from "../engine/mark-types";
import type { SeriesPage } from "../engine/stats-types";
import { ReadInterrupted } from "./house-stats";
import { closesFeed, correlationsFeed, financingFeed } from "./market-feeds";
import { setup } from "./live-fake";

const DAY = 86_400_000;
const TODAY = 20_000;
const NOW = TODAY * DAY + 3_600_000;
const flow = (entries: { ts: number; value: string }[]): SeriesPage => ({
  metric: "financing", market: 1, resolution: "1d", kind: "flow", unit: "usd", begins_ms: NOW - 40 * DAY, begins_seq: 0, from_genesis: true, retained_from_ms: null, entries, next: null, max_limit: 2000,
});
const history = (market: number): MarkPage => ({
  entries: Array.from({ length: 20 }, (_, i) => {
    const close = String(100 + ((i * (market + 3)) % 7) + i);
    return { ts: (TODAY - 20 + i) * DAY, open: close, high: close, low: close, close, provenance: "log_derived" as const };
  }),
  next: null,
});

describe("a market page's feeds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("reads financing for the market as a year of daily buckets", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    client.seriesPage = flow([{ ts: NOW - DAY, value: "12.5" }]);
    const got = await financingFeed(store, 7, "0xaa").read(null, () => true);
    expect(client.seriesQueries).toEqual([{ metric: "financing", market: 7, resolution: "1d", fromMs: Math.floor((NOW - 365 * DAY) / DAY) * DAY, toMs: NOW, limit: 367 }]);
    expect(got.points).toEqual([{ ts: NOW - DAY, value: 12.5 }]);
  });

  it("reads a server that does not know the metric as not serving it, and passes other refusals on", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    client.statsError = new EngineError(400, "unknown metric");
    await expect(financingFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 404 });
    client.statsError = new EngineError(500, "failed");
    await expect(financingFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 500 });
  });

  it("reads the closing prices of the complete days in the window, and no others", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    const entry = (day: number, close: string) => ({ ts: day * DAY, open: close, high: close, low: close, close, provenance: "log_derived" as const });
    client.marksPages = [{ entries: [entry(TODAY - 40, "9"), entry(TODAY - 31, "10"), entry(TODAY - 2, "11"), entry(TODAY - 1, "12"), entry(TODAY, "13")], next: null }];
    const closes = await closesFeed(store, 1, "0xaa").read(null, () => true);
    expect(client.marksReads).toEqual([{ market: 1, resolution: "1d", fromMs: NOW - 33 * DAY, toMs: NOW }]);
    // Today's unfinished day and the days before the window are left out.
    expect(closes).toEqual([{ day: TODAY - 31, close: 10 }, { day: TODAY - 2, close: 11 }, { day: TODAY - 1, close: 12 }]);
  });

  describe("correlations", () => {
    const others = [1, 2, 3, 4].map((id) => ({ id, symbol: `M${id}` }));
    const asked = (client: ReturnType<typeof setup>["client"]) => client.marksReads.map((r) => r.market);
    const answer = (client: ReturnType<typeof setup>["client"], failing: readonly number[] = []) => {
      client.marksReads = [];
      client.marks = async (market, resolution, fromMs, toMs) => {
        client.marksReads.push({ market, resolution, fromMs, toMs });
        if (failing.includes(market)) throw new EngineError(503, "unavailable");
        return history(market);
      };
    };

    it("reads the other markets one after another", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      let open = 0;
      let most = 0;
      client.marks = async (market) => {
        open += 1;
        most = Math.max(most, open);
        await Promise.resolve();
        open -= 1;
        return history(market);
      };
      const rows = await correlationsFeed(store, 1, others, "0xaa").read(null, () => true);
      expect(most).toBe(1);
      expect(rows.map((r) => r.symbol)).toEqual(["M2", "M3", "M4"]);
      expect(rows.every((r) => r.result?.kind === "value" && !r.failed)).toBe(true);
    });

    it("gives a market whose history fails no result, or the one it had, marks it failed and tries it again at the next scan", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client, [3]);
      const feed = correlationsFeed(store, 1, others, "0xaa");
      const first = await feed.read(null, () => true);
      expect(first.map((r) => [r.symbol, r.failed, r.result === null])).toEqual([["M2", false, false], ["M3", true, true], ["M4", false, false]]);
      // The next scan comes an hour on; M3 answers now, then fails again, keeping the figure it gave.
      store.patch({ now: NOW + 3_600_000 });
      answer(client);
      const second = await feed.read(first, () => true);
      expect(second[1]).toMatchObject({ symbol: "M3", failed: false });
      expect(asked(client)).toEqual([1, 2, 3, 4]);
      store.patch({ now: NOW + 7_200_000 });
      answer(client, [3]);
      const third = await feed.read(second, () => true);
      expect(third[1]).toMatchObject({ symbol: "M3", failed: true, result: second[1]?.result });
    });

    it("throws an interruption, and keeps nothing, when nothing follows the read any longer; a later read asks only for what was not read", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client);
      let calls = 0;
      const feed = correlationsFeed(store, 1, others, "0xaa");
      await expect(feed.read(null, () => calls++ < 2)).rejects.toBeInstanceOf(ReadInterrupted);
      expect(asked(client)).toEqual([1, 2, 3]);
      client.marksReads = [];
      const rows = await feed.read(null, () => true);
      expect(rows.map((r) => r.symbol)).toEqual(["M2", "M3", "M4"]);
      expect(asked(client)).toEqual([4]);
    });

    it("reads no market's history more than once an hour across pages, and again once the hour has passed", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client);
      await correlationsFeed(store, 1, others, "0xaa").read(null, () => true);
      await correlationsFeed(store, 2, others, "0xaa").read(null, () => true);
      await closesFeed(store, 3, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([1, 2, 3, 4]);
      store.patch({ now: NOW + 3_600_000 });
      await correlationsFeed(store, 2, others, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([1, 2, 3, 4, 2, 1, 3, 4]);
    });

    it("shares a read in progress, and holds a failed one for the pace a feed keeps for it", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client, [1]);
      await expect(Promise.all([closesFeed(store, 1, "0xaa").read(null, () => true), closesFeed(store, 1, "0xaa").read(null, () => true)])).rejects.toMatchObject({ status: 503 });
      expect(asked(client)).toEqual([1]);
      // The market answers now, but nothing asks for it before ten seconds are up, whichever feed is asking.
      answer(client);
      store.patch({ now: NOW + 9_999 });
      await expect(closesFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 503 });
      expect(asked(client)).toEqual([]);
      store.patch({ now: NOW + 10_000 });
      await closesFeed(store, 1, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([1]);
    });

    it("holds any other failed read for two minutes", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      client.marksReads = [];
      client.marks = async (market, resolution, fromMs, toMs) => {
        client.marksReads.push({ market, resolution, fromMs, toMs });
        throw new EngineError(500, "failed");
      };
      await expect(closesFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 500 });
      store.patch({ now: NOW + 119_999 });
      await expect(closesFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 500 });
      expect(asked(client)).toEqual([1]);
      store.patch({ now: NOW + 120_000 });
      await expect(closesFeed(store, 1, "0xaa").read(null, () => true)).rejects.toMatchObject({ status: 500 });
      expect(asked(client)).toEqual([1, 1]);
    });

    it("does not ask a failed market for its history again when another market page is opened, and marks its row failed", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client, [3]);
      await correlationsFeed(store, 1, others, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([1, 2, 3, 4]);
      client.marksReads = [];
      store.patch({ now: NOW + 5_000 });
      const rows = await correlationsFeed(store, 2, others, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([]);
      expect(rows.map((r) => [r.symbol, r.failed])).toEqual([["M1", false], ["M3", true], ["M4", false]]);
    });

    it("keeps what one verified enclave signed apart from what another signs", async () => {
      const { client, store } = setup();
      store.patch({ now: NOW });
      answer(client);
      await correlationsFeed(store, 1, others, "0xaa").read(null, () => true);
      expect(asked(client)).toEqual([1, 2, 3, 4]);
      // The replacement enclave's answers are read afresh, and a read of the old one never fills the new one's.
      await correlationsFeed(store, 1, others, "0xbb").read(null, () => true);
      expect(asked(client)).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
      expect(correlationsFeed(store, 1, others, "0xaa").key).not.toBe(correlationsFeed(store, 1, others, "0xbb").key);
      expect(financingFeed(store, 1, "0xaa").key).not.toBe(financingFeed(store, 1, "0xbb").key);
      expect(closesFeed(store, 1, "0xaa").key).not.toBe(closesFeed(store, 1, null).key);
    });

    it("is a feed of its own for each set of markets, so a market listed later is followed", () => {
      const { store } = setup();
      const feed = (ids: number[]) => correlationsFeed(store, 1, ids.map((id) => ({ id, symbol: `M${id}` })), "0xaa").key;
      expect(feed([2, 3])).not.toBe(feed([2, 3, 4]));
      expect(feed([2, 3])).toBe(feed([2, 3]));
    });
  });
});
