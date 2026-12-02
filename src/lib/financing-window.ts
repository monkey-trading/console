/** A market's financing over the last days, counted by date: a day on which no rollover charged has no entry. */

import type { SeriesPoint } from "./house-series";

export const DAY_MS = 86_400_000;

/** The points of the last `days` days ending with day number `day` (days since 1970, UTC), which that day included. */
export function lastDays(points: readonly SeriesPoint[], day: number, days: number): SeriesPoint[] {
  return points.filter((p) => p.ts > (day - days) * DAY_MS);
}

/** The start of the window, in milliseconds: midnight UTC `days` days before day number `day`. A record that begins after it covers the window only in part. */
export function windowStartMs(day: number, days: number): number {
  return (day - days) * DAY_MS;
}
