/** Tests for the levels' rules as the engine's V79 holds them: the side and distance a level must keep, what a change measures, and a level's result. */

import { describe, expect, it } from "vitest";

import type { LevelKind, MarketView } from "./engine/types";
import { fixedFromInt, parseFixed, type Fixed } from "./fixed";
import { guaranteedMinDistanceBps, guaranteedPremium, guaranteedSpecOf, checkLevel, checkTrailStart, decodeLevels, decodeTrailingStop, formatLevel, levelsWire, minLevelDistance, movedLevels, nearestTrail, NO_LEVELS, noLevels, offeredLevelDistance, offeredTrails, parseLevel, parseTrail, resultAtLevel, trailStopAt, trailText } from "./levels";

const f = (text: string): Fixed => parseFixed(text) ?? 0n;
const REF = fixedFromInt(100_000);

describe("checkLevel", () => {
  // 30 bps of 100,000 is 300: a long's take profit from 100,300, its stop loss to 99,700, and the other way for a short.
  const cases: [string, LevelKind, boolean, string, "wrong_side" | "too_close" | null][] = [
    ["a long's take profit at the bound", "take_profit", true, "100300", null],
    ["a long's take profit a billionth short of it", "take_profit", true, "100299.999999999", "too_close"],
    ["a long's take profit at the reference", "take_profit", true, "100000", "too_close"],
    ["a long's take profit below the reference", "take_profit", true, "99999", "wrong_side"],
    ["a long's stop loss at the bound", "stop_loss", true, "99700", null],
    ["a long's stop loss inside it", "stop_loss", true, "99800", "too_close"],
    ["a long's stop loss above the reference", "stop_loss", true, "100001", "wrong_side"],
    ["a short's take profit at the bound", "take_profit", false, "99700", null],
    ["a short's take profit above the reference", "take_profit", false, "100100", "wrong_side"],
    ["a short's stop loss at the bound", "stop_loss", false, "100300", null],
    ["a short's stop loss inside it", "stop_loss", false, "100200", "too_close"],
    ["a short's stop loss below the reference", "stop_loss", false, "99000", "wrong_side"],
  ];
  it.each(cases)("judges %s", (_, kind, long, level, why) => {
    const refused = checkLevel(kind, f(level), long, REF, 30);
    expect(refused === null ? null : refused.why).toBe(why);
  });

  it("names the nearest level accepted, the distance rounded up as the engine rounds it", () => {
    // 30 bps of 99,980.123456789 is 299.9403703703667, which the engine rounds up to 299.940370371.
    const reference = f("99980.123456789");
    const refused = checkLevel("take_profit", f("100000"), true, reference, 30);
    expect(refused).toEqual({ kind: "take_profit", why: "too_close", level: f("100000"), bound: f("100280.063827160"), reference, minDistanceBps: 30 });
    // At the bound a take profit passes, and a billionth inside it is refused; a stop loss's bound rounds away below.
    expect(checkLevel("take_profit", f("100280.063827160"), true, reference, 30)).toBeNull();
    expect(checkLevel("take_profit", f("100280.063827159"), true, reference, 30)?.why).toBe("too_close");
    expect(checkLevel("stop_loss", f("99680.183086418"), true, reference, 30)).toBeNull();
    expect(checkLevel("stop_loss", f("99680.183086419"), true, reference, 30)?.why).toBe("too_close");
  });
});

describe("movedLevels", () => {
  it("keeps only the levels a change sets anew or moves, as the engine measures them", () => {
    const held = { takeProfit: fixedFromInt(110), stopLoss: fixedFromInt(90), trailBps: null, guaranteed: false };
    expect(movedLevels({ takeProfit: fixedFromInt(110), stopLoss: fixedFromInt(95), trailBps: null, guaranteed: false }, held)).toEqual({ takeProfit: null, stopLoss: fixedFromInt(95), trailBps: null, guaranteed: false });
    expect(movedLevels({ takeProfit: fixedFromInt(120), stopLoss: fixedFromInt(90), trailBps: null, guaranteed: false }, held)).toEqual({ takeProfit: fixedFromInt(120), stopLoss: null, trailBps: null, guaranteed: false });
    expect(movedLevels({ takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false }, held)).toEqual({ takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false });
    expect(movedLevels(held, { takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false })).toEqual(held);
  });
});

describe("parseLevel", () => {
  it("reads a level exactly as typed, empty as none, and refuses anything else with the reason", () => {
    expect(parseLevel(" ", "take profit")).toEqual({ kind: "empty" });
    expect(parseLevel("97500.5", "stop loss")).toEqual({ kind: "level", level: f("97500.5") });
    expect(parseLevel("97,500", "stop loss")).toEqual({ kind: "refused", message: "Enter the stop loss in digits, such as 61250.50." });
    expect(parseLevel("0", "take profit")).toEqual({ kind: "refused", message: "Enter a take profit above zero." });
    expect(parseLevel("1000000001", "take profit")).toEqual({ kind: "refused", message: "The take profit is above the highest price the server accepts." });
    expect(parseLevel("1000000000", "take profit")).toEqual({ kind: "level", level: fixedFromInt(1_000_000_000) });
  });
});

describe("the wire", () => {
  it("decodes the account read's levels, a malformed one as absent, and writes each set level back", () => {
    expect(decodeLevels({ take_profit: "105000", stop_loss: "nope" })).toEqual({ takeProfit: fixedFromInt(105_000), stopLoss: null, trailBps: null, guaranteed: false });
    expect(decodeLevels(undefined)).toEqual({ takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false });
    expect(levelsWire({ takeProfit: null, stopLoss: f("97500.5"), trailBps: null, guaranteed: false })).toEqual({ stop_loss: "97500.5" });
  });

  it("takes a market's distance only from a positive whole number, as every V79 listing names one", () => {
    const view = (bps?: number) => ({ min_level_distance_bps: bps }) as unknown as MarketView; // only the field read here
    expect([view(30), view(undefined), view(0), view(1.5)].map(minLevelDistance)).toEqual([30, null, null, null]);
  });

  it("offers a listed distance only once the node runs V79, as a listing may name one before the activation that takes it up", () => {
    const view = (bps?: number) => ({ min_level_distance_bps: bps }) as unknown as MarketView; // only the field read here
    expect([null, 78, 79, 80].map((version) => offeredLevelDistance(view(30), version))).toEqual([null, null, 30, 30]);
    expect(offeredLevelDistance(view(undefined), 79)).toBeNull();
  });
});

describe("formatLevel", () => {
  it("shows a level at the market's places, keeping any finer digit it was set with", () => {
    expect(formatLevel(f("97500.5"), 2)).toBe("97,500.50");
    expect(formatLevel(f("97500.555"), 2)).toBe("97,500.555");
    expect(formatLevel(f("1.0825"), 5)).toBe("1.08250");
  });
});

describe("resultAtLevel", () => {
  it("gives what closing at the level realises before the fee, rounded down as the engine books it", () => {
    const usd = (x: Fixed) => x;
    // 0.3 x 10.000000001 is 3.0000000003, a fraction of a billionth that rounds down.
    expect(resultAtLevel(true, fixedFromInt(100), f("0.3"), f("110.000000001"), usd)).toBe(fixedFromInt(3));
    expect(resultAtLevel(false, fixedFromInt(100), f("-0.5"), fixedFromInt(90), usd)).toBe(fixedFromInt(5));
    expect(resultAtLevel(true, fixedFromInt(100), fixedFromInt(1), fixedFromInt(95), usd)).toBe(fixedFromInt(-5));
  });
});

describe("parseTrail", () => {
  const cases: [string, string, number | string][] = [
    ["a whole percentage", "2", 200],
    ["one decimal", "1.5", 150],
    ["two decimals, the engine's basis point", "0.35", 35],
    ["a leading zero and one decimal", "0.3", 30],
    ["the widest the engine takes", "50", 5_000],
    ["surrounding spaces", " 1.25 ", 125],
  ];
  it.each(cases)("reads %s as basis points", (_, text, bps) => {
    expect(parseTrail(text)).toEqual({ kind: "trail", bps });
  });

  it("is empty for a blank field", () => {
    expect(parseTrail("  ")).toEqual({ kind: "empty" });
  });

  const refused: [string, string][] = [
    ["a letter", "1.5x"],
    ["a percent sign", "1.5%"],
    ["a comma", "1,5"],
    ["a sign", "-1"],
    ["a bare decimal point", "1."],
    ["no whole part", ".5"],
    ["more than two decimals", "0.123"],
    ["zero", "0"],
    ["zero with decimals", "0.00"],
  ];
  it.each(refused)("refuses %s, saying why", (_, text) => {
    const read = parseTrail(text);
    expect(read.kind).toBe("refused");
    expect(read.kind === "refused" ? read.message : "").toMatch(/^Enter /);
  });
});

describe("a trailing stop", () => {
  it("shows its distance in percent, with no trailing zeros", () => {
    expect([150, 30, 5, 200, 5_000].map(trailText)).toEqual(["1.5", "0.3", "0.05", "2", "50"]);
  });

  it("stands the distance below the best price of a long and above that of a short, the distance rounded up", () => {
    expect(trailStopAt(true, REF, 150)).toBe(fixedFromInt(98_500));
    expect(trailStopAt(false, REF, 150)).toBe(fixedFromInt(101_500));
    // 150 bps of 99,999.999999999 is 1,499.999999999985, which rounds up to the next billionth.
    expect(trailStopAt(true, f("99999.999999999"), 150)).toBe(f("99999.999999999") - f("1500"));
  });

  it("starts, for a long, where the market price puts it, and is refused when that is closer to the closing price than the minimum distance", () => {
    // Closing at 99,980, a stop must lie at or below 99,680.06; a 30 bps trail from 100,000 starts at 99,700.
    const close = checkTrailStart(30, true, REF, f("99980"), 30);
    expect(close.first).toBe(fixedFromInt(99_700));
    expect(close.refusal).toMatchObject({ kind: "stop_loss", why: "too_close", level: fixedFromInt(99_700) });
    expect(checkTrailStart(35, true, REF, f("99980"), 30).refusal).toBeNull();
    // The same from the other side for a short, closing at 100,020.
    expect(checkTrailStart(30, false, REF, f("100020"), 30).refusal).toMatchObject({ why: "too_close", level: fixedFromInt(100_300) });
    expect(checkTrailStart(35, false, REF, f("100020"), 30).refusal).toBeNull();
  });

  it("finds the smallest whole basis point distance that is accepted", () => {
    expect(nearestTrail(true, REF, f("99980"), 30)).toBe(32);
    expect(checkTrailStart(32, true, REF, f("99980"), 30).refusal).toBeNull();
    expect(checkTrailStart(31, true, REF, f("99980"), 30).refusal).not.toBeNull();
    // A short closing at 100,020 needs a stop from 100,320.06: 32 bps starts at 100,320, 33 at 100,330.
    expect(nearestTrail(false, REF, f("100020"), 30)).toBe(33);
    expect(checkTrailStart(32, false, REF, f("100020"), 30).refusal).not.toBeNull();
    // A closing price more than 50% from the market price has no accepted distance.
    expect(nearestTrail(true, REF, f("40000"), 30)).toBeNull();
  });

  it("is read from the account as its distance, and its level apart from the levels", () => {
    expect(decodeLevels({ take_profit: "110", trail_bps: 150, trailing_stop: "98.5" })).toEqual({ takeProfit: fixedFromInt(110), stopLoss: null, trailBps: 150, guaranteed: false });
    expect(decodeTrailingStop({ trail_bps: 150, trailing_stop: "98.5" })).toBe(f("98.5"));
    expect(decodeTrailingStop({ trail_bps: 150 })).toBeNull();
    expect(decodeTrailingStop(undefined)).toBeNull();
    // A distance that is not a positive whole number is no trailing stop.
    for (const trail_bps of [0, -5, 1.5, Number.NaN]) expect(decodeLevels({ trail_bps }).trailBps).toBeNull();
  });

  it("is named on the wire by its distance, in place of a stop loss, and counts as a level", () => {
    expect(levelsWire({ takeProfit: null, stopLoss: null, trailBps: 150, guaranteed: false })).toEqual({ trail_bps: 150 });
    expect(levelsWire({ takeProfit: fixedFromInt(110), stopLoss: null, trailBps: 150, guaranteed: false })).toEqual({ take_profit: "110", trail_bps: 150 });
    expect(noLevels({ ...NO_LEVELS, trailBps: 150, guaranteed: false })).toBe(false);
    expect(noLevels(NO_LEVELS)).toBe(true);
  });

  it("is moved only by a distance the position does not already hold", () => {
    const held = { takeProfit: null, stopLoss: null, trailBps: 150, guaranteed: false };
    expect(movedLevels({ ...held }, held).trailBps).toBeNull();
    expect(movedLevels({ ...held, trailBps: 200, guaranteed: false }, held).trailBps).toBe(200);
    expect(movedLevels({ ...NO_LEVELS, trailBps: 150, guaranteed: false }, { ...NO_LEVELS, stopLoss: fixedFromInt(95) }).trailBps).toBe(150);
    expect(movedLevels({ ...NO_LEVELS, stopLoss: fixedFromInt(95) }, held).stopLoss).toBe(fixedFromInt(95));
  });

  it("is offered once the server runs V96 or later in a market that takes levels", () => {
    const view = { min_level_distance_bps: 30 } as MarketView;
    expect([null, 95, 96, 97].map((version) => offeredTrails(view, version))).toEqual([false, false, true, true]);
    expect(offeredTrails({} as MarketView, 96)).toBe(false);
  });
});

describe("a guaranteed stop's terms", () => {
  const SPEC = { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 };
  const view = { min_level_distance_bps: 30, guaranteed_stop: SPEC } as MarketView;

  it("are offered once the server runs V97 or later in a market whose listing names them", () => {
    expect([null, 96, 97, 98].map((version) => guaranteedSpecOf(view, version))).toEqual([null, null, SPEC, SPEC]);
    expect(guaranteedSpecOf({ ...view, guaranteed_stop: undefined } as MarketView, 97)).toBeNull();
    expect(guaranteedSpecOf({ ...view, min_level_distance_bps: undefined } as MarketView, 97)).toBeNull();
    expect(guaranteedSpecOf({ ...view, guaranteed_stop: { ...SPEC, premium_tenth_bps: 0 } } as MarketView, 97)).toBeNull();
  });

  it("widen the distance to the larger of the listing's and the stress level's multiple of it, rounded up", () => {
    expect([10_000, 25_000, 5_000, 0, 10_001].map((multiplier) => guaranteedMinDistanceBps(SPEC, multiplier))).toEqual([100, 250, 100, 100, 101]);
  });

  it("charge the rate on the position's value at the level, in USD rounded up", () => {
    const usd = (amount: Fixed) => amount;
    expect(guaranteedPremium(fixedFromInt(1), fixedFromInt(98_000), SPEC, usd)).toBe(fixedFromInt(49));
    expect(guaranteedPremium(fixedFromInt(-1), f("98000.000000001"), SPEC, usd)).toBe(fixedFromInt(49) + 1n);
    expect(guaranteedPremium(fixedFromInt(1), fixedFromInt(98_000), SPEC, (amount) => amount * 2n)).toBe(fixedFromInt(98));
  });

  it("are read from the account as a flag on a stop loss, and sent as one", () => {
    expect(decodeLevels({ stop_loss: "98000", guaranteed_stop: true })).toEqual({ takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true });
    expect(decodeLevels({ guaranteed_stop: true }).guaranteed).toBe(false);
    expect(decodeLevels({ stop_loss: "98000" }).guaranteed).toBe(false);
    expect(levelsWire({ takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true })).toEqual({ stop_loss: "98000", guaranteed_stop: true });
    expect(levelsWire({ takeProfit: null, stopLoss: null, trailBps: null, guaranteed: true })).toEqual({});
  });

  it("are checked again for a stop that becomes guaranteed, though it lies where it did", () => {
    const held = { takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: false };
    expect(movedLevels({ ...held, guaranteed: true }, held)).toEqual({ takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true });
    expect(movedLevels({ ...held, guaranteed: true }, { ...held, guaranteed: true })).toEqual(NO_LEVELS);
    expect(movedLevels({ ...held, stopLoss: fixedFromInt(97_000), guaranteed: true }, { ...held, guaranteed: true })).toMatchObject({ stopLoss: fixedFromInt(97_000), guaranteed: true });
    // Made ordinary again, it is a stop loss moved by nothing.
    expect(movedLevels(held, { ...held, guaranteed: true })).toEqual(NO_LEVELS);
  });
});
