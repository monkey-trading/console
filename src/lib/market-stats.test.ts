/** Tests for a market page's statistics: the days they cover, volatility and correlation. */

import { describe, expect, it } from "vitest";

import type { MarkEntry } from "./engine/mark-types";
import { correlation, dailyCloses, MIN_COMMON_DAYS, MIN_RETURNS, periodsPerYear, STATS_WINDOW_DAYS, volatility, type DailyClose } from "./market-stats";

const DAY = 86_400_000;
const TODAY = 20_000;
const NOW = TODAY * DAY + 3_600_000;
const entry = (day: number, close: string): MarkEntry => ({ ts: day * DAY, open: close, high: close, low: close, close, provenance: "log_derived" });
const closes = (prices: readonly number[], first = 1): DailyClose[] => prices.map((close, i) => ({ day: first + i, close }));

describe("dailyCloses", () => {
  it("leaves out today, days before the window and prices that are not positive, and returns the rest in order", () => {
    const entries = [entry(TODAY, "5"), entry(TODAY - 1, "4"), entry(TODAY - STATS_WINDOW_DAYS - 2, "9"), entry(TODAY - STATS_WINDOW_DAYS - 1, "3"), entry(TODAY - 3, "0")];
    expect(dailyCloses(entries, NOW)).toEqual([{ day: TODAY - STATS_WINDOW_DAYS - 1, close: 3 }, { day: TODAY - 1, close: 4 }]);
  });
});

describe("volatility", () => {
  it("is nothing before enough returns exist", () => {
    expect(volatility(closes(Array.from({ length: MIN_RETURNS }, () => 100)), 365)).toBeNull();
  });

  it("is zero for a price that does not move, and scales with the square root of the year's days", () => {
    expect(volatility(closes(Array.from({ length: MIN_RETURNS + 1 }, () => 100)), 365)).toBe(0);
    const prices = Array.from({ length: 21 }, (_, i) => 100 * (i % 2 === 0 ? 1 : 1.01));
    const crypto = volatility(closes(prices), 365) ?? 0;
    const shares = volatility(closes(prices), 252) ?? 0;
    expect(crypto / shares).toBeCloseTo(Math.sqrt(365 / 252), 10);
    // Alternating up and down by 1% gives log returns of about ±1%, whose sample deviation is about 1% a day.
    expect(crypto).toBeCloseTo(0.00995 * Math.sqrt(365), 2);
  });
});

describe("periodsPerYear", () => {
  it("counts every day for crypto and trading days for the rest", () => {
    expect(periodsPerYear("crypto")).toBe(365);
    expect(periodsPerYear("equity")).toBe(252);
    expect(periodsPerYear("fx")).toBe(252);
  });
});

describe("correlation", () => {
  const base = Array.from({ length: 20 }, (_, i) => 100 + ((i * 7) % 11) + i);

  it("is 1 for a market against itself and for one that moves in proportion", () => {
    const a = closes(base);
    const result = correlation(a, closes(base.map((p) => p * 3)));
    expect(result).toMatchObject({ kind: "value", days: 20 });
    expect(result.kind === "value" ? result.value : 0).toBeCloseTo(1, 10);
  });

  it("is -1 for a market that moves the opposite way", () => {
    const result = correlation(closes(base), closes(base.map((p) => 1_000 / p)));
    expect(result.kind === "value" ? result.value : 0).toBeLessThan(-0.99);
  });

  it("uses only the days both markets have a closing price", () => {
    const a = closes(base);
    const withGaps = closes(base).filter((c) => c.day % 2 === 0);
    const result = correlation(a, withGaps);
    expect(result).toMatchObject({ days: withGaps.length });
  });

  it("says so when too few days are shared, and when a price did not move", () => {
    expect(correlation(closes(base), closes(base.slice(0, MIN_COMMON_DAYS - 1)))).toEqual({ kind: "few", days: MIN_COMMON_DAYS - 1 });
    expect(correlation(closes(base), closes(base.map(() => 50)))).toEqual({ kind: "flat", days: 20 });
  });
});
