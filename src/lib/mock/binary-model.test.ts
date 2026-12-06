/** Tests for the mock's binary pricing: the root, the normal table, a life's deviation, the yes mid and its floor, the quote's spread, tick and clamp, and the ladder's round steps and grid. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, SCALE } from "../fixed";
import { deviationOf, gridStrikes, isqrt, normalMicros, roundStep, yesMid, yesQuote, type QuoteTerms } from "./binary-model";

const YEAR_MS = 31_536_000_000;
const DAY_MS = 86_400_000;
const cents = (n: number) => (BigInt(n) * SCALE) / 100n;
const TERMS: QuoteTerms = { lagMoveTenthBps: 17, baseSpread: (35n * SCALE) / 1_000n, maxSpread: SCALE / 5n, tick: SCALE / 1_000n };

describe("isqrt", () => {
  it("rounds the root down, and takes 0 and 1 as themselves", () => {
    expect([0n, 1n, 3n, 4n, 99n, 100n, 10n ** 18n].map(isqrt)).toEqual([0n, 1n, 1n, 2n, 9n, 10n, 10n ** 9n]);
  });

  it("refuses a negative number", () => {
    expect(() => isqrt(-1n)).toThrow("isqrt of a negative number: -1");
  });
});

describe("normalMicros", () => {
  it("reads the table at its points, symmetric about zero", () => {
    expect([0n, 1_000_000n, -1_000_000n, 2_000_000n].map(normalMicros)).toEqual([500_000n, 841_345n, 158_655n, 977_250n]);
  });

  it("draws a straight line between two points, truncating", () => {
    // Half way from 0.00 (500000) to 0.05 (519939).
    expect(normalMicros(25_000n)).toBe(509_969n);
  });

  it("stays flat past the table's last point at 4", () => {
    expect(normalMicros(4_000_000n)).toBe(999_968n);
    expect(normalMicros(9_000_000n)).toBe(999_968n);
    expect(normalMicros(-9_000_000n)).toBe(32n);
  });
});

describe("deviationOf", () => {
  it("is the index times the level over a year, and the root of a quarter of it over a quarter", () => {
    expect(deviationOf(fixedFromInt(100_000), 9_000, YEAR_MS)).toBe(fixedFromInt(90_000));
    expect(deviationOf(fixedFromInt(100_000), 9_000, YEAR_MS / 4)).toBe(fixedFromInt(45_000));
  });

  it("is nothing with no life left", () => {
    expect(deviationOf(fixedFromInt(100_000), 9_000, 0)).toBe(0n);
    expect(deviationOf(fixedFromInt(100_000), 9_000, -5)).toBe(0n);
  });
});

describe("yesMid", () => {
  it("is a half at the index, and the table's value a deviation either side", () => {
    const spot = fixedFromInt(100_000);
    expect(yesMid(spot, spot, 9_000, YEAR_MS)).toBe(SCALE / 2n);
    expect(yesMid(spot, fixedFromInt(10_000), 9_000, YEAR_MS)).toBe(841_345_000n);
    expect(yesMid(spot, fixedFromInt(190_000), 9_000, YEAR_MS)).toBe(158_655_000n);
  });

  it("keeps a cent from 0 and from 1", () => {
    const spot = fixedFromInt(100_000);
    expect(yesMid(spot, fixedFromInt(200_000), 9_000, DAY_MS)).toBe(cents(1));
    expect(yesMid(spot, fixedFromInt(1_000), 9_000, DAY_MS)).toBe(cents(99));
  });

  it("is none with no life left", () => {
    expect(yesMid(fixedFromInt(100_000), fixedFromInt(100_000), 9_000, 0)).toBeNull();
  });
});

describe("yesQuote", () => {
  it("quotes the base spread about the mid, the ask rounded up and the bid down to the tick", () => {
    const spot = fixedFromInt(100_000);
    // At the index a day out: the lag term is far under 3.5 cents, so the spread is the base.
    expect(yesQuote(spot, spot, 9_000, DAY_MS, TERMS)).toEqual({ bid: 482_000_000n, ask: 518_000_000n, mid: SCALE / 2n });
  });

  it("widens to twice the lag term near expiry and refuses a spread past the largest", () => {
    const spot = fixedFromInt(100_000);
    const near = yesQuote(spot, spot, 9_000, 60_000, TERMS);
    expect(near).not.toBeNull();
    expect((near?.ask ?? 0n) - (near?.bid ?? 0n)).toBeGreaterThan(TERMS.baseSpread);
    expect(yesQuote(spot, spot, 9_000, 1_000, TERMS)).toBeNull();
  });

  it("keeps the bid and the ask within one tick of 0 and 1", () => {
    const quote = yesQuote(fixedFromInt(100_000), fixedFromInt(200_000), 9_000, DAY_MS, TERMS);
    expect(quote).toEqual({ bid: TERMS.tick, ask: 28_000_000n, mid: cents(1) });
  });
});

describe("roundStep", () => {
  it("takes the round step nearest in proportion: 1, 2, 2.5 or 5 times a power of ten", () => {
    expect([1_234, 1_600, 2_300, 3_600, 7_000].map((n) => roundStep(fixedFromInt(n)))).toEqual([1_000, 2_000, 2_500, 5_000, 5_000].map(fixedFromInt));
  });
});

describe("gridStrikes", () => {
  it("lays strikes a step apart about the nearest grid point, out to the reach either side", () => {
    expect(gridStrikes(fixedFromInt(67_420), fixedFromInt(1_000), 0n, fixedFromInt(2_600))).toEqual([65_000, 66_000, 67_000, 68_000, 69_000].map(fixedFromInt));
  });

  it("shifts the grid by an offset, and lists no strike at or below zero", () => {
    // About 750, the offset grid's point nearest 600: the rung two below it would be -250.
    expect(gridStrikes(fixedFromInt(600), fixedFromInt(500), fixedFromInt(250), fixedFromInt(1_000))).toEqual([250, 750, 1_250, 1_750].map(fixedFromInt));
  });
});
