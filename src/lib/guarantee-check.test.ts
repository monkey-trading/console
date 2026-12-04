/** Tests for what the ticket and the editor check of a guaranteed stop loss: its distance, the shut-market rules and its premium. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, parseFixed, type Fixed } from "./fixed";
import { checkGuarantee, movedFurther, type GuaranteeDraft } from "./guarantee-check";
import { NO_LEVELS } from "./levels";

const q = (text: string): Fixed => parseFixed(text) ?? 0n;
const SPEC = { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 };
const NEW = { ...NO_LEVELS, stopLoss: q("98000"), guaranteed: true };
/** A guaranteed stop at 98,000 on a long of 1 BTC closing at 99,980, set anew. */
const draft = (patch: Partial<GuaranteeDraft> = {}): GuaranteeDraft => ({
  terms: { spec: SPEC, multiplierBps: 10_000, toUsdUp: (amount) => amount }, level: q("98000"), measured: NEW, held: NO_LEVELS, long: true, reference: q("99980"), shut: false, qty: fixedFromInt(1), inherited: null, places: 2, ...patch,
});

describe("a guaranteed stop's distance", () => {
  it("must lie the listing's distance beyond the closing price, and names the nearest level accepted", () => {
    // 1% of 99,980 is 999.80: the stop must be at 98,980.20 or lower.
    expect(checkGuarantee(draft({ level: q("98980.2") })).problem).toBeNull();
    expect(checkGuarantee(draft({ level: q("98980.21") })).problem).toBe(
      "Guaranteed stop too close to the closing price. In this market, a guaranteed stop loss on a long position must be at least 1% below the current closing price of 99,980.00, a distance that widens while the market is under stress. Set a stop loss of 98,980.20 or lower.",
    );
  });

  it("is measured the other way for a short", () => {
    const short = draft({ long: false, reference: q("100020"), level: q("101019.99") });
    expect(checkGuarantee(short).problem).toContain("on a short position must be at least 1% above the current closing price of 100,020.00");
    expect(checkGuarantee({ ...short, level: q("101020.2") }).problem).toBeNull();
  });

  it("widens with the market's stress level to the larger of the listing's distance and its multiple", () => {
    // 2.5 times 1% is 2.5%: 99,980 less 2,499.50 is 97,480.50.
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 25_000, toUsdUp: (a) => a } })).problem).toContain("must be at least 2.5% below");
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 25_000, toUsdUp: (a) => a }, level: q("97480.5") })).problem).toBeNull();
    // A multiple below one never narrows it.
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 5_000, toUsdUp: (a) => a }, level: q("98980.21") })).problem).toContain("at least 1% below");
  });

  it("is not measured again for a stop the position already holds guaranteed", () => {
    expect(checkGuarantee(draft({ level: q("99900"), measured: NO_LEVELS, held: { ...NEW, stopLoss: q("99900") } })).problem).toBeNull();
  });
});

describe("a guaranteed stop's premium", () => {
  it("is the market's rate on the position's value at the stop's level, rounded up, said with what it holds back", () => {
    // 0.05% of 98,000 is 49.
    expect(checkGuarantee(draft()).note).toBe("The premium on this position would be $49.00, charged only if the stop loss is triggered.");
    expect(checkGuarantee(draft({ level: q("98000.01"), qty: q("0.5") })).note).toContain("$24.50");
  });

  it("is not said with no rate to convert at, or no size", () => {
    expect(checkGuarantee(draft({ terms: { spec: SPEC, multiplierBps: 10_000, toUsdUp: null } })).note).toBeNull();
    expect(checkGuarantee(draft({ qty: 0n })).note).toBeNull();
  });

  it("is said for the stop a larger position keeps, with no distance measured for it", () => {
    const kept = draft({ level: null, measured: NO_LEVELS, inherited: q("98000"), qty: fixedFromInt(2) });
    expect(checkGuarantee(kept)).toEqual({ problem: null, note: expect.stringContaining("$98.00"), range: null });
  });

  it("holds a new distance unchecked until the trading terms give the stress level's multiple, though it checks nothing for a stop it does not measure", () => {
    const unknown = { spec: SPEC, multiplierBps: null, toUsdUp: (amount: Fixed) => amount };
    expect(checkGuarantee(draft({ terms: unknown })).problem).toBe("A guaranteed stop loss cannot be checked at the moment. It will be checked once the trading terms have loaded.");
    expect(checkGuarantee(draft({ terms: unknown, measured: NO_LEVELS, held: { ...NEW } })).problem).toBeNull();
  });

  it("is said even for a stop the position holds, and for none where the market offers no guarantee", () => {
    expect(checkGuarantee(draft({ measured: NO_LEVELS })).note).toContain("$49.00");
    expect(checkGuarantee(draft({ terms: null }))).toEqual({ problem: null, note: null, range: null });
    expect(checkGuarantee(draft({ level: null }))).toEqual({ problem: null, note: null, range: null });
  });
});

describe("a guaranteed stop while its market cannot trade", () => {
  const shut = (patch: Partial<GuaranteeDraft> = {}) => draft({ reference: null, shut: true, held: { ...NEW, stopLoss: q("98000") }, ...patch });
  const SHUT = "While this market is closed or has no price, a guaranteed stop loss can only be moved further away, made an ordinary stop loss, or removed. Try again once the market has a price.";

  it("may be moved further away, never set or moved nearer", () => {
    expect(checkGuarantee(shut({ level: q("97000"), measured: { ...NEW, stopLoss: q("97000") } })).problem).toBeNull();
    expect(checkGuarantee(shut({ level: q("98500"), measured: { ...NEW, stopLoss: q("98500") } })).problem).toBe(SHUT);
    expect(checkGuarantee(shut({ held: NO_LEVELS })).problem).toBe(SHUT);
  });

  it("is moved further the other way for a short", () => {
    const held = { ...NEW, stopLoss: q("102000") };
    expect(checkGuarantee(shut({ long: false, held, level: q("103000"), measured: { ...NEW, stopLoss: q("103000") } })).problem).toBeNull();
    expect(checkGuarantee(shut({ long: false, held, level: q("101500"), measured: { ...NEW, stopLoss: q("101500") } })).problem).toBe(SHUT);
  });

  it("says a move further is one only from a guaranteed stop", () => {
    expect(movedFurther(true, { ...NEW, stopLoss: q("98000") }, q("97999"))).toBe(true);
    expect(movedFurther(true, { ...NEW, stopLoss: q("98000") }, q("98000"))).toBe(false);
    expect(movedFurther(true, { ...NO_LEVELS, stopLoss: q("98000") }, q("97000"))).toBe(false);
  });
});
