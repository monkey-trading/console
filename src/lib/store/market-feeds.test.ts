/** Tests for a market page's feeds: financing a server may not serve, and correlations read one market at a time. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineError } from "../engine/client";
import type { MarkPage } from "../engine/mark-types";
import type { SeriesPage } from "../engine/stats-types";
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

  it("reads financing as a year of daily buckets for the market", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    client.seriesPage = flow([{ ts: NOW - DAY, value: "12.5" }]);
    const got = await financingFeed(store, 1).read(null, () => true);
    expect(client.statsReads).toEqual([`series:financing:${Math.floor((NOW - 365 * DAY) / DAY) * DAY}:367`]);
    expect(got.points).toEqual([{ ts: NOW - DAY, value: 12.5 }]);
  });

  it("reads a server that does not know the metric as not serving it, and passes other refusals on", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    client.statsError = new EngineError(400, "unknown metric");
    await expect(financingFeed(store, 1).read(null, () => true)).rejects.toMatchObject({ status: 404 });
    client.statsError = new EngineError(500, "failed");
    await expect(financingFeed(store, 1).read(null, () => true)).rejects.toMatchObject({ status: 500 });
  });

  it("reads the closing prices of the complete days in the window", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    client.marksPages = [history(1)];
    const closes = await closesFeed(store, 1).read(null, () => true);
    expect(client.marksReads).toEqual([{ market: 1, resolution: "1d", fromMs: NOW - 33 * DAY, toMs: NOW }]);
    expect(closes).toHaveLength(20);
  });

  it("reads the other markets one after another, gives none a result when its history fails, and stops once nothing follows it", async () => {
    const { client, store } = setup();
    store.patch({ now: NOW });
    let open = 0;
    let most = 0;
    client.marks = async (market) => {
      open += 1;
      most = Math.max(most, open);
      await Promise.resolve();
      open -= 1;
      if (market === 3) throw new EngineError(404, "no history");
      return history(market);
    };
    const others = [1, 2, 3, 4].map((id) => ({ id, symbol: `M${id}` }));
    const rows = await correlationsFeed(store, 1, others).read(null, () => true);
    expect(most).toBe(1);
    expect(rows.map((r) => r.symbol)).toEqual(["M2", "M3", "M4"]);
    expect(rows[1]?.result).toBeNull();
    expect(rows[0]?.result?.kind).toBe("value");
    let asked = 0;
    const stopped = await correlationsFeed(store, 1, others).read(null, () => asked++ < 2);
    expect(stopped.length).toBeLessThan(3);
  });
});
