/**
 * A market page's price statistics, worked from the node's daily marks: how much a market's price
 * has moved day to day (volatility) and how closely two markets move together (correlation). The
 * figures are floats for display alone, never for an amount of money.
 */

import { fixedFromWire, fixedToNumber } from "./fixed";
import type { AssetClass } from "./engine/types";
import type { MarkEntry } from "./engine/mark-types";

const DAY_MS = 86_400_000;

/** The days of price history the statistics cover, counted back from the last complete day. */
export const STATS_WINDOW_DAYS = 30;
/** The fewest daily returns a volatility needs before it is shown. */
export const MIN_RETURNS = 10;
/** The fewest days two markets must both have a closing price in the window before their correlation is shown. */
export const MIN_COMMON_DAYS = 10;

/** One day's closing price: the day as a count of UTC days since 1970, and the price. */
export interface DailyClose {
  day: number;
  close: number;
}

/**
 * The closing prices of the complete days in the window ending the day before `nowMs`, oldest first.
 * The day that contains `nowMs` is left out, since its price is still moving.
 */
export function dailyCloses(entries: readonly MarkEntry[], nowMs: number): DailyClose[] {
  const today = Math.floor(nowMs / DAY_MS);
  return entries
    .map((entry) => ({ day: Math.floor(entry.ts / DAY_MS), close: fixedToNumber(fixedFromWire(entry.close)) }))
    .filter((c) => c.day < today && c.day >= today - STATS_WINDOW_DAYS - 1 && c.close > 0)
    .sort((a, b) => a.day - b.day);
}

/** The days a year is taken to hold when annualising: every day for crypto, which trades throughout, and trading days for the rest. */
export function periodsPerYear(assetClass: AssetClass): number {
  return assetClass === "crypto" ? 365 : 252;
}

/** The most days that may separate two closing prices for the move between them to count as one day's return: a crypto market trades every day, so none may be missing; the rest are shut at weekends and on holidays. */
export function maxReturnGapDays(assetClass: AssetClass): number {
  return assetClass === "crypto" ? 1 : 4;
}

/** The log returns between consecutive closing prices no more than `maxGap` days apart. */
function logReturns(closes: readonly DailyClose[], maxGap = Number.POSITIVE_INFINITY): number[] {
  return closes.flatMap((c, i) => {
    const before = closes[i - 1];
    return before === undefined || c.day - before.day > maxGap ? [] : [Math.log(c.close / before.close)];
  });
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * The annualised volatility: the sample standard deviation of the daily log returns between
 * consecutive closing prices at most `maxGap` days apart, scaled by the square root of `periods`.
 * A move across a longer gap is not a day's return and is left out. Null with fewer than
 * `MIN_RETURNS` returns. As a fraction: 0.45 is 45%.
 */
export function volatility(closes: readonly DailyClose[], periods: number, maxGap: number): number | null {
  const returns = logReturns(closes, maxGap);
  if (returns.length < MIN_RETURNS) return null;
  const m = mean(returns);
  const variance = returns.reduce((sum, r) => sum + (r - m) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(periods);
}

/** A pair's correlation, or the reason there is none. */
export type Correlation = { kind: "value"; value: number; days: number } | { kind: "few"; days: number } | { kind: "flat"; days: number };

/**
 * The correlation of two markets' daily log returns over the days both have a closing price: each
 * return runs between consecutive common days, so both markets' returns cover the same span.
 * `few` when fewer than `MIN_COMMON_DAYS` days are shared, `flat` when either price did not move.
 */
export function correlation(a: readonly DailyClose[], b: readonly DailyClose[]): Correlation {
  const second = new Map(b.map((c) => [c.day, c.close]));
  const common = a.flatMap((c) => {
    const other = second.get(c.day);
    return other === undefined ? [] : [{ day: c.day, first: c.close, second: other }];
  });
  if (common.length < MIN_COMMON_DAYS) return { kind: "few", days: common.length };
  const x = logReturns(common.map((c) => ({ day: c.day, close: c.first })));
  const y = logReturns(common.map((c) => ({ day: c.day, close: c.second })));
  const mx = mean(x);
  const my = mean(y);
  let cross = 0;
  let sx = 0;
  let sy = 0;
  x.forEach((value, i) => {
    const dx = value - mx;
    const dy = (y[i] ?? 0) - my;
    cross += dx * dy;
    sx += dx * dx;
    sy += dy * dy;
  });
  if (sx === 0 || sy === 0) return { kind: "flat", days: common.length };
  return { kind: "value", value: Math.max(-1, Math.min(1, cross / Math.sqrt(sx * sy))), days: common.length };
}
