/** Tests for V102's guaranteed-stop terms: the maximum distance, the class stress multiples and the premium that rises with distance, as the engine reads them. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, formatUsd, parseFixed, type Fixed } from "./fixed";
import { checkGuarantee, type GuaranteeDraft } from "./guarantee-check";
import { describeGuaranteedReject, GUARANTEE_NO_MARK } from "./guaranteed-words";
import { describeLevelReject } from "./level-words";
import { guaranteedDistanceBps, guaranteedTooFar, guaranteedMaxDistanceBps, guaranteedMinDistanceBps, guaranteedMultipleBps, guaranteedPremium, guaranteedRateTenthBps, guaranteedSpecOf, NO_LEVELS } from "./levels";
import type { GuaranteedStopSpecWire, MarketView } from "./engine/types";

const q = (text: string): Fixed => parseFixed(text) ?? 0n;
const V97 = { premium_tenth_bps: 80, min_distance_bps: 30, gap_budget_bps: 1_000, cap_bps: 2_000 };
const SPEC: GuaranteedStopSpecWire = { ...V97, max_distance_bps: 1_000, stress_multiples: { level_1_bps: 70_000, level_2_bps: 150_000 }, premium_slope_milli: 2_000 };
const view = (spec: GuaranteedStopSpecWire) => ({ id: 1, symbol: "BTC-USD", min_level_distance_bps: 30, guaranteed_stop: spec }) as unknown as MarketView;

describe("a market's terms by protocol version", () => {
  it("carry the V102 fields only from V102, as the engine ignores them before", () => {
    expect(guaranteedSpecOf(view(SPEC), 101)).toEqual(V97);
    expect(guaranteedSpecOf(view(SPEC), 102)).toEqual(SPEC);
    expect(guaranteedSpecOf(view(V97), 102)).toEqual(V97);
  });
});

describe("the stress multiple", () => {
  it("is the listing's own at levels 1 and 2, once at level 0 and level 2's above, else the table's", () => {
    expect([0, 1, 2, 3].map((level) => guaranteedMultipleBps(SPEC, level, 40_000))).toEqual([10_000, 70_000, 150_000, 150_000]);
    expect(guaranteedMultipleBps(V97, 1, 40_000)).toBe(40_000);
    expect(guaranteedMultipleBps(V97, 1, null)).toBeNull();
  });
});

describe("the distances", () => {
  it("widen by the multiple, the maximum as the minimum does, rounded up and never narrowed", () => {
    expect(guaranteedMinDistanceBps(SPEC, 70_000)).toBe(210);
    expect(guaranteedMaxDistanceBps(SPEC, 70_000)).toBe(7_000);
    expect(guaranteedMinDistanceBps(SPEC, 5_000)).toBe(30);
    expect(guaranteedMinDistanceBps({ ...SPEC, min_distance_bps: 33 }, 15_000)).toBe(50);
    expect(guaranteedMaxDistanceBps(V97, 70_000)).toBeNull();
  });

  it("measure a stop's distance in whole bps rounded up, none for the wrong side", () => {
    expect(guaranteedDistanceBps(true, q("99000"), q("100000"))).toBe(100);
    expect(guaranteedDistanceBps(true, q("99000"), q("99990"))).toBe(100);
    expect(guaranteedDistanceBps(true, q("99899.9"), q("100000"))).toBe(11);
    expect(guaranteedDistanceBps(false, q("101000"), q("100000"))).toBe(100);
    expect(guaranteedDistanceBps(true, q("101000"), q("100000"))).toBe(0);
  });
});

describe("the premium rate", () => {
  const rate = (level: string, reference = "100000", long = true) => guaranteedRateTenthBps(SPEC, long, q(level), q(reference), 30);

  it("is the listing's at the minimum distance and nearer, and rises by the slope for each whole bp beyond it", () => {
    expect([rate("99700"), rate("99900")]).toEqual([80, 80]);
    // 100 bps is 70 beyond the minimum: 2,000 milli-tenths each is 140 tenths of a bp more.
    expect(rate("99000")).toBe(220);
    expect(rate("101000", "100000", false)).toBe(220);
  });

  it("rounds the rise up and holds it to 10% of the position", () => {
    expect(guaranteedRateTenthBps({ ...SPEC, premium_slope_milli: 1 }, true, q("99000"), q("100000"), 30)).toBe(81);
    expect(rate("10000")).toBe(10_000);
  });

  it("is the listing's rate where it names no slope", () => {
    expect(guaranteedRateTenthBps(V97, true, q("50000"), q("100000"), 30)).toBe(80);
  });

  it("prices the position's value at the level, rounded up", () => {
    // 217.80 on one unit at 99,000: 2.2 bps.
    expect(formatUsd(guaranteedPremium(fixedFromInt(1), q("99000"), SPEC, (amount) => amount, 220))).toBe("$217.80");
  });
});

describe("what a guaranteed stop's field says", () => {
  const draft = (patch: Partial<GuaranteeDraft> = {}): GuaranteeDraft => ({
    terms: { spec: SPEC, multiplierBps: 10_000, toUsdUp: (amount) => amount }, level: q("99000"), measured: { ...NO_LEVELS, stopLoss: q("99000"), guaranteed: true }, held: NO_LEVELS, long: true, reference: q("100000"), shut: false, qty: fixedFromInt(1), inherited: null, places: 2, ...patch,
  });

  it("gives the range the market allows at its stress level now", () => {
    expect(checkGuarantee(draft()).range).toBe("In this market, a guaranteed stop loss must lie between 0.3% and 10% from the closing price, a range that widens while the market is under stress.");
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 70_000, toUsdUp: (a: Fixed) => a } })).range).toContain("between 2.1% and 70%");
  });

  it("gives no range where the market has no maximum, or the stop is not guaranteed", () => {
    expect(checkGuarantee(draft({ terms: { spec: V97, multiplierBps: 10_000, toUsdUp: (a) => a } })).range).toBeNull();
    expect(checkGuarantee(draft({ measured: NO_LEVELS })).range).toBeNull();
  });

  it("says the premium at the distance chosen, higher the further the stop is", () => {
    expect(checkGuarantee(draft({ level: q("99700"), measured: { ...NO_LEVELS, stopLoss: q("99700"), guaranteed: true } })).note).toBe("The premium on this position at this distance would be $79.76, charged only if the stop loss is triggered. It is higher for a stop set further from the closing price.");
    expect(checkGuarantee(draft()).note).toContain("$217.80");
  });

  it("says no premium for a stop kept through an order, whose rate was set when the stop was", () => {
    expect(checkGuarantee(draft({ level: null, inherited: q("99000"), measured: NO_LEVELS })).note).toBeNull();
  });

  it("keeps saying the listing's premium where it rises not", () => {
    expect(checkGuarantee(draft({ terms: { spec: V97, multiplierBps: 10_000, toUsdUp: (a) => a } })).note).toContain("$79.20");
  });

  it("refuses a stop past the maximum, naming the furthest level accepted, for a long and a short", () => {
    // 10% of 100,000 is 10,000: a long's stop must be at 90,000 or higher.
    expect(checkGuarantee(draft({ level: q("90000"), measured: { ...NO_LEVELS, stopLoss: q("90000"), guaranteed: true } })).problem).toBeNull();
    expect(checkGuarantee(draft({ level: q("89999"), measured: { ...NO_LEVELS, stopLoss: q("89999"), guaranteed: true } })).problem).toBe(
      "Guaranteed stop too far from the closing price. In this market, a guaranteed stop loss on a long position can be at most 10% below the current closing price of 100,000.00, a distance that widens while the market is under stress. Set a stop loss of 90,000.00 or higher, or use an ordinary stop loss.",
    );
    const short = draft({ long: false, level: q("110001"), measured: { ...NO_LEVELS, stopLoss: q("110001"), guaranteed: true } });
    expect(checkGuarantee(short).problem).toContain("on a short position can be at most 10% above");
    expect(checkGuarantee({ ...short, level: q("110000"), measured: { ...NO_LEVELS, stopLoss: q("110000"), guaranteed: true } }).problem).toBeNull();
  });

  it("widens the maximum with the stress level, and holds a stop at the old maximum fine", () => {
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 70_000, toUsdUp: (a: Fixed) => a }, level: q("30000"), measured: { ...NO_LEVELS, stopLoss: q("30000"), guaranteed: true } })).problem).toBeNull();
  });

  it("is as before in a market with no maximum", () => {
    expect(checkGuarantee(draft({ terms: { spec: V97, multiplierBps: 10_000, toUsdUp: (a) => a }, level: q("10000"), measured: { ...NO_LEVELS, stopLoss: q("10000"), guaranteed: true } })).problem).toBeNull();
  });
});

describe("the server's refusal of a stop that is too far", () => {
  const reject = { kind: "guaranteed_stop_too_far", level: "89999", max_distance_bps: 1_000, reference: "100000" } as const;
  it("is worded for the trader, however it arrives", () => {
    const text = "The guaranteed stop at 89,999 was not accepted. In this market, a guaranteed stop must be at most 10% from the closing price, which was 100,000 when your request was processed, and that distance widens while the market is under stress. Set the stop loss nearer that price, or use an ordinary stop loss.";
    expect(describeGuaranteedReject(reject)).toBe(text);
    expect(describeLevelReject(reject)).toBe(text);
  });
});

describe("the maximum distance, rounded as the engine rounds it", () => {
  it("reaches the distance rounded up, so a stop the engine accepts is not refused for a billionth", () => {
    // 10% of 100.000000001 rounds up to 10.000000001: the furthest long stop is 90, the furthest short 110.000000002.
    const reference = parseFixed("100.000000001") ?? 0n;
    expect(guaranteedTooFar(true, q("90"), reference, 1_000)).toBe(false);
    expect(guaranteedTooFar(true, q("89.999999999"), reference, 1_000)).toBe(true);
    expect(guaranteedTooFar(false, q("110.000000002"), reference, 1_000)).toBe(false);
    expect(guaranteedTooFar(false, q("110.000000003"), reference, 1_000)).toBe(true);
  });
});

describe("a stop the position holds, and a stop moved while the market cannot trade", () => {
  const stop = (price: string) => ({ ...NO_LEVELS, stopLoss: q(price), guaranteed: true });
  const base = (patch: Partial<GuaranteeDraft> = {}): GuaranteeDraft => ({
    terms: { spec: SPEC, multiplierBps: 10_000, toUsdUp: (amount) => amount, lastMark: q("100000") }, level: q("95000"), measured: stop("95000"), held: stop("99000"), long: true, reference: null, shut: true, qty: fixedFromInt(1), inherited: null, places: 2, ...patch,
  });

  it("says no premium for a stop kept as it is, whose rate was set with it", () => {
    const kept = base({ reference: q("110000"), shut: false, level: q("99000"), measured: NO_LEVELS, held: stop("99000") });
    expect(checkGuarantee(kept).note).toBeNull();
  });

  it("is moved further away within the maximum distance of the last mark, and refused beyond it", () => {
    expect(checkGuarantee(base()).problem).toBeNull();
    const far = checkGuarantee(base({ level: q("89999"), measured: stop("89999") }));
    expect(far.problem).toContain("Guaranteed stop too far from the closing price");
    expect(far.problem).toContain("Set a stop loss of 90,000.00 or higher");
  });

  it("is refused while the market has no price at all to measure it from", () => {
    expect(checkGuarantee(base({ terms: { spec: SPEC, multiplierBps: 10_000, toUsdUp: (amount) => amount, lastMark: null } })).problem).toBe(GUARANTEE_NO_MARK);
  });

  it("is not held to a maximum where the market has none", () => {
    expect(checkGuarantee(base({ terms: { spec: V97, multiplierBps: 10_000, toUsdUp: (amount) => amount, lastMark: null }, level: q("10000"), measured: stop("10000") })).problem).toBeNull();
  });
});
