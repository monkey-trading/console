/** Tests for a market's financing window: the last days by date, not by entry. */

import { describe, expect, it } from "vitest";

import { DAY_MS, lastDays, windowStartMs } from "./financing-window";

const DAY = 20_000;
const at = (day: number, value = 1) => ({ ts: day * DAY_MS, value });

describe("lastDays", () => {
  it("keeps the 30 days that end with today, today included, and nothing earlier", () => {
    const points = [at(DAY - 31), at(DAY - 30), at(DAY - 29), at(DAY - 1), at(DAY)];
    expect(lastDays(points, DAY, 30).map((p) => p.ts / DAY_MS)).toEqual([DAY - 29, DAY - 1, DAY]);
  });

  it("counts days, not entries, so a sparse series does not reach back past the window", () => {
    // Four entries over 100 days: only the one inside the last 30 days counts.
    const points = [at(DAY - 100), at(DAY - 70), at(DAY - 40), at(DAY - 3)];
    expect(lastDays(points, DAY, 30)).toEqual([at(DAY - 3)]);
  });

  it("starts its window at midnight 30 days back", () => {
    expect(windowStartMs(DAY, 30)).toBe((DAY - 30) * DAY_MS);
  });
});
