/** Tests for knock-outs (V103) as the console reads them: the symbols, the range of a level, the words and the ticket's figures. */

import { describe, expect, it } from "vitest";

import { metaFor } from "./engine/meta";
import type { OrderPreviewWire } from "./engine/portfolio-types";
import type { AccountView, MarketView } from "./engine/types";
import { fixedFromInt, parseFixed, type Fixed } from "./fixed";
import { describeLevelReject } from "./level-words";
import { displaySymbol, facingAccount, facingQty, knockOutOf, knockOutRange, splitKnockOutSymbol } from "./knock-out";
import { describeKnockOutHeld, describeKnockOutMargin, describeKnockOutRange, describeKnockOutUnavailable } from "./knock-out-words";
import { fieldProblem, knockOutFigures, knockOutPreviewKey, rangeOf, knockOutPreviewRequest, parseLevelText } from "./knock-out-ticket";
import { decodeAccount } from "./models";
import type { AccountModel } from "./models";
import { previewTicket } from "./ticket";
import { btcAt } from "./ticket-fixtures";

const q = (text: string): Fixed => parseFixed(text) ?? 0n;
const SPEC = { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000, max_distance_bps: 1_000, stress_multiples: { level_1_bps: 70_000, level_2_bps: 150_000 }, premium_slope_milli: 2_000 };
const range = (patch: Partial<Parameters<typeof knockOutRange>[0]> = {}) => knockOutRange({ bull: true, price: q("100000"), spec: SPEC, multiplierBps: 10_000, minLevelBps: 30, floorBps: 0, ...patch });

describe("a knock-out market's symbol and terms", () => {
  it("is shown as its underlying's, with its direction, and plain markets as before", () => {
    expect(displaySymbol("BTC-USD-BULL")).toBe("BTC / USD Bull");
    expect(displaySymbol("US500-BEAR")).toBe("US500 Bear");
    expect(displaySymbol("EUR-USD")).toBe("EUR / USD");
    expect(splitKnockOutSymbol("ETH-USD-BEAR")).toEqual({ underlying: "ETH-USD", direction: "bear" });
    expect(splitKnockOutSymbol("ETH-USD")).toBeNull();
  });

  it("names the product from its underlying, with its places", () => {
    expect(metaFor("BTC-USD-BULL")).toMatchObject({ name: "Bitcoin bull knock-out", places: 2 });
    expect(metaFor("EUR-USD-BEAR")).toMatchObject({ name: "Euro / US dollar bear knock-out", places: 5 });
    expect(metaFor("BTC-USD").name).toBe("Bitcoin");
  });

  it("is read from the market's `knock_out` and from nothing else", () => {
    const view = { id: 101, symbol: "BTC-USD-BULL", knock_out: { direction: "bull", underlying: 1 } } as unknown as MarketView;
    expect(knockOutOf(view)).toEqual({ direction: "bull", underlying: 1 });
    expect(knockOutOf({ id: 1, symbol: "BTC-USD" } as unknown as MarketView)).toBeNull();
    expect(knockOutOf({ id: 1, knock_out: { direction: "sideways", underlying: 1 } } as unknown as MarketView)).toBeNull();
  });

  it("faces the way it gains: a bear's quantity is flipped, any other position's is its own", () => {
    expect([facingQty({ direction: "bear", underlying: 1 }, fixedFromInt(2)), facingQty({ direction: "bull", underlying: 1 }, fixedFromInt(2)), facingQty(null, fixedFromInt(2))]).toEqual([fixedFromInt(-2), fixedFromInt(2), fixedFromInt(2)]);
  });
});

describe("the range of a level", () => {
  it("lies for a bull below the price, from the widest minimum to the maximum", () => {
    const r = range();
    // The guaranteed stop's own 1% is the widest minimum here, and its maximum 10%.
    expect([r.minBps, r.maxBps, r.nearest, r.furthest, r.none]).toEqual([100, 1_000, q("99000"), q("90000"), false]);
  });

  it("lies for a bear above the price", () => {
    const r = range({ bull: false });
    expect([r.nearest, r.furthest]).toEqual([q("101000"), q("110000")]);
  });

  it("is held to the tier's floor where that is the widest, and to the market's own minimum", () => {
    expect(range({ floorBps: 500 }).minBps).toBe(500);
    expect(range({ floorBps: 500 }).nearest).toBe(q("95000"));
    expect(range({ minLevelBps: 250 }).minBps).toBe(250);
  });

  it("widens with the stress level's multiple, the maximum as the minimum", () => {
    const r = range({ multiplierBps: 70_000 });
    expect([r.minBps, r.maxBps]).toEqual([700, 7_000]);
  });

  it("has no level where the tier's floor is wider than the furthest the market names", () => {
    expect(range({ floorBps: 1_500 }).none).toBe(true);
    // Measured as the spec names it, before stress widens it.
    expect(range({ floorBps: 1_500, multiplierBps: 70_000 }).none).toBe(true);
    expect(range({ floorBps: 1_000 }).none).toBe(false);
  });

  it("is limited by the position's value where the market names no maximum: a bear to twice the price, a bull to above zero", () => {
    const open = { ...SPEC, max_distance_bps: undefined } as unknown as typeof SPEC;
    expect(range({ bull: false, spec: open }).furthest).toBe(q("200000"));
    expect(range({ spec: open }).furthest).toBe(q("10"));
    expect(range({ bull: false, spec: open }).maxBps).toBeNull();
  });
});

describe("what the ticket says", () => {
  it("gives a bull's range between its two levels, with the tier's floor where it is not zero", () => {
    expect(describeKnockOutRange(range(), true, 2)).toBe("The level must lie between 90,000.00 and 99,000.00, which is 1% to 10% below the price, a range that widens while the market is under stress.");
    expect(describeKnockOutRange(range({ bull: false, floorBps: 500 }), false, 2)).toBe("The level must lie between 105,000.00 and 110,000.00, which is 5% to 10% above the price, a range that widens while the market is under stress. Your volume tier needs at least 5%.");
  });

  it("says no level is allowed where the tier's floor passes the maximum", () => {
    expect(describeKnockOutRange(range({ floorBps: 1_500 }), true, 2)).toMatch(/does not take a knock-out in this market/);
  });

  it("says what the buy holds back and when the premium is paid", () => {
    expect(describeKnockOutMargin(q("1234.5"), q("12.34"))).toBe("This position can lose at most $1,234.50. A premium of $12.34 is paid only if the level is reached, and margin is held back for both.");
    expect(describeKnockOutHeld("58,000.00", "$1,234.50")).toBe("Level 58,000.00, most you can lose $1,234.50");
  });

  it("words each refusal of the engine, naming the tier where it is the cause", () => {
    expect(describeKnockOutUnavailable("tier 0 holds a knock-out's level at least 500 bps from the price it opens at")).toBe("Your volume tier 0 needs a knock-out's level to be at least 5% from the price it opens at. Set the level further from the price.");
    expect(describeKnockOutUnavailable("tier 1's margin floor is wider than the market's maximum distance")).toMatch(/^Your volume tier 1 does not take a knock-out in this market/);
    expect(describeKnockOutUnavailable("a sell only reduces a knock-out and there is no position")).toBe("You hold no position in this knock-out to sell.");
    expect(describeKnockOutUnavailable("a buy names the knock-out's level as its guaranteed stop")).toBe("A knock-out buy needs a level. Enter the level at which the position closes.");
    expect(describeKnockOutUnavailable("a knock-out's margin is at most its notional: the level lies within twice the price")).toBe("A bear knock-out's level can be at most twice the price.");
    expect(describeKnockOutUnavailable("something new")).toBe("This knock-out order cannot be placed. Something new.");
    expect(describeLevelReject({ kind: "knock_out_unavailable", reason: "an add names the level the position holds" })).toBe("To add to this knock-out, keep the level it already has.");
  });
});

describe("the ticket's reads", () => {
  it("takes a level as digits and a point, above zero", () => {
    expect([parseLevelText("58000.5"), parseLevelText(" 58000 "), parseLevelText("0"), parseLevelText("-5"), parseLevelText("5e3"), parseLevelText("")]).toEqual([q("58000.5"), q("58000"), null, null, null, null]);
  });

  it("previews a buy with its level and a sell as a reduction, and asks nothing without a size or a level", () => {
    expect(knockOutPreviewRequest("0xa", 101, "buy", q("0.5"), q("58000"))).toEqual({ account: "0xa", market: 101, side: "buy", qty: "0.5", reduceOnly: false, level: "58000" });
    expect(knockOutPreviewRequest("0xa", 101, "sell", q("0.5"), null)).toEqual({ account: "0xa", market: 101, side: "sell", qty: "0.5", reduceOnly: true });
    expect(knockOutPreviewRequest("0xa", 101, "buy", q("0.5"), null)).toBeNull();
    expect(knockOutPreviewRequest("0xa", 101, "buy", 0n, q("58000"))).toBeNull();
  });

  it("names a request by everything it asks", () => {
    const a = knockOutPreviewRequest("0xa", 101, "buy", q("0.5"), q("58000"));
    const b = knockOutPreviewRequest("0xa", 101, "buy", q("0.5"), q("57000"));
    if (a === null || b === null) throw new Error("requests");
    expect(knockOutPreviewKey(a)).not.toBe(knockOutPreviewKey(b));
  });

  it("reads the price and the figures from the server's answer, and none from a refusal or a failure", () => {
    const answer = { fill: { qty: "0.5", price: "61000.5", mid: "61000", spread_bps: 1, increases: true }, knock_out: { level: "58000", premium: "3.1", margin: "1500.25" }, refused: null } as unknown as OrderPreviewWire;
    expect(knockOutFigures(answer)).toEqual({ price: q("61000.5"), margin: q("1500.25"), premium: q("3.1") });
    expect(knockOutFigures({ ...answer, refused: { kind: "market_closed" } })).toBeNull();
    expect(knockOutFigures("failed")).toBeNull();
    expect(knockOutFigures(null)).toBeNull();
  });
});

describe("the account read", () => {
  it("gives a knock-out position its level, premium and margin, and others none", () => {
    const view = { balance: "0", equity: "0", margin: "0", positions: { "101": { qty: "0.5", entry: "61000" }, "1": { qty: "1", entry: "60000" } }, orders: {}, toxicity_bps: 0, knock_outs: { "101": { level: "58000", premium: "3.1", margin: "1500" } } } as unknown as AccountView;
    const positions = decodeAccount(view).positions;
    const knock = positions.find((p) => p.market === 101);
    const plain = positions.find((p) => p.market === 1);
    expect(knock?.knockOut).toEqual({ level: q("58000"), premium: q("3.1"), margin: q("1500") });
    expect(plain?.knockOut).toBeUndefined();
  });

  it("leaves out a malformed standing", () => {
    const view = { balance: "0", equity: "0", margin: "0", positions: { "101": { qty: "0.5", entry: "61000" } }, orders: {}, toxicity_bps: 0, knock_outs: { "101": { level: "x", premium: "1", margin: "1" } } } as unknown as AccountView;
    expect(decodeAccount(view).positions[0]?.knockOut).toBeUndefined();
  });
});

describe("the range with a spread, as the engine measures it", () => {
  it("measures the guaranteed distance from the closing price and the tier's floor from the opening price", () => {
    // A bull closes at the bid, 99,980, and opens at the offer, 100,020: the 1% minimum is from the first, a 5% floor from the second.
    const near = knockOutRange({ bull: true, price: q("99980"), opening: q("100020"), spec: SPEC, multiplierBps: 10_000, minLevelBps: 30, floorBps: 0 });
    expect(near.nearest).toBe(q("98980.2"));
    const floored = knockOutRange({ bull: true, price: q("99980"), opening: q("100020"), spec: SPEC, multiplierBps: 10_000, minLevelBps: 30, floorBps: 500 });
    expect(floored.nearest).toBe(q("95019"));
  });

  it("bounds a bear at twice its closing price", () => {
    const open = { ...SPEC, max_distance_bps: undefined } as unknown as typeof SPEC;
    expect(knockOutRange({ bull: false, price: q("100020"), opening: q("99980"), spec: open, multiplierBps: 10_000, minLevelBps: 30, floorBps: 0 }).furthest).toBe(q("200040"));
  });
});

describe("the ticket's field problems", () => {
  it("are read for a buy only: a take profit typed on a buy does not block a sell", () => {
    expect(fieldProblem("buy", "58000", "abc")).toBe("Enter the take profit in digits, such as 66000.50.");
    expect(fieldProblem("buy", "x", "")).toBe("Enter the level in digits, such as 58000.50.");
    expect(fieldProblem("sell", "x", "abc")).toBeNull();
    expect(fieldProblem("buy", "58000", "")).toBeNull();
  });
});

describe("the range from the node's quotes", () => {
  const bearMarket = { ...({ id: 102, symbol: "BTC-USD-BEAR", mark: q("100000"), stress: 0, view: { id: 102, min_level_distance_bps: 30, guaranteed_stop: SPEC } } as unknown as import("./models").MarketModel), knockOut: { direction: "bear", underlying: 1 } as const };
  const state = { protocolVersion: 103, pricingCurrent: false, houseParams: null } as unknown as import("./store/state").ConsoleState;
  // The node's ladder is the trader's: the offer is what a buy pays and the bid what a sell receives, for a bear as for a bull.
  const quote = { ask: [{ qty: "1", price: "100020" }], bid: [{ qty: "1", price: "99980" }] } as unknown as import("./engine/quote-types").MarketQuote;

  it("measures a bear's distance from the bid it closes at, not the offer it opens at", () => {
    // 1% of 99,980 above it: 100,979.80.
    expect(rangeOf(state, bearMarket, null, quote)?.nearest).toBe(q("100979.8"));
    expect(rangeOf(state, bearMarket, null)?.nearest).toBe(q("101000"));
  });
});

describe("the simulated build's estimate of closing a bear", () => {
  it("prices buying it back as a reduction of the short it is, across the spread bands, not an increase to twice its size", async () => {
    const market = await btcAt(100_000);
    const bear = { ...market, id: 102, knockOut: { direction: "bear" as const, underlying: 1 } };
    const position = (qty: Fixed) => ({ market: 102, qty, entry: q("100000"), closeout: null, closeFee: null });
    const held = (qty: Fixed): AccountModel => ({ balance: q("10000000"), unfinalised: 0n, equity: q("10000000"), margin: 0n, positions: [position(qty)], orders: [] });
    const close = (account: AccountModel | null) => previewTicket({ market: bear, side: "buy", qty: q("15"), slippageBps: 25, account, houseNav: q("20000000") }).quote?.price;
    // 15 BTC is inside the first band; as an increase to 30 its later part pays the wider bands.
    const reduce = close(facingAccount(held(q("15")), bear));
    expect(reduce).toBe(close(held(q("-15"))));
    expect(reduce).not.toBe(close(held(q("15"))));
    expect(facingAccount(held(q("15")), market)).toEqual(held(q("15")));
    expect(facingAccount(null, bear)).toBeNull();
  });
});
