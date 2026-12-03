/** Tests for the ticket's pair of linked orders: the legs each shape rests, the side of the market price each price must lie on, the size, and the places. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "./fixed";
import { afterSend, checkPair, offeredPairs, pairLegs, pairOrders, PAIRS_PROTOCOL, reachedFromBelow, startingPairSize, type PairDraft, type PairTyped } from "./pair";
import { NO_FX_PRICE } from "./ticket";
import { btcAt, q, quotedIn } from "./ticket-fixtures";
import type { TicketLimits } from "./tier-view";

const market = await btcAt(100_000);
const draft = (patch: Partial<PairDraft> = {}): PairDraft => ({ shape: "breakout", size: "0.1", prices: ["101000", "99000"], ...patch });
const limits = (resting: number, orderLimit: number | null = 25): TicketLimits => ({ tier: 0, bestPriceBound: null, leverage: null, weekendSets: false, orderLimit, resting, levelSlots: 0 });
const LONG = fixedFromInt(1);
const SHORT = fixedFromInt(-1);

describe("the size a pair starts at", () => {
  it("is the whole position for an exit, cut to the size field's step, and none while no position is held", () => {
    expect(startingPairSize(market, "exit", q("1.23456789"), ["", ""])).toBe("1.234567");
    expect(startingPairSize(market, "exit", q("-2"), ["", ""])).toBe("2");
    expect(startingPairSize(market, "exit", 0n, ["", ""])).toBe("");
  });

  it("is the smallest size worth the minimum at the lowest price typed for a breakout, so a sell stop below the mark is not refused at it", () => {
    const atMark = startingPairSize(market, "breakout", 0n, ["", ""]);
    const atLow = startingPairSize(market, "breakout", 0n, ["101000", "90000"]);
    expect(Number(atLow)).toBeGreaterThan(Number(atMark));
    expect(checkPair(market, { shape: "breakout", size: atLow, prices: ["101000", "90000"] }, 0n, null)?.priceProblems).toEqual([null, null]);
    expect(startingPairSize(market, "breakout", 0n, ["abc", "0"])).toBe(atMark);
  });
});

describe("what is typed after a pair is sent", () => {
  const typed: PairTyped = { shape: "breakout", epoch: 3, size: "0.1", prices: ["101000", "99000"] };
  const sent = { shape: "breakout" as const, size: "0.1", prices: ["101000", "99000"] as [string, string] };

  it("clears what was sent and leaves a field the trader changed meanwhile", () => {
    expect(afterSend(typed, sent, 3)).toEqual({ ...typed, size: null, prices: ["", ""] });
    expect(afterSend({ ...typed, size: "0.2", prices: ["101000", "98000"] }, sent, 3)).toEqual({ ...typed, size: "0.2", prices: ["", "98000"] });
  });

  it("leaves a draft typed for another shape alone, though it holds the same text", () => {
    const exit: PairTyped = { ...typed, shape: "exit", epoch: 4 };
    expect(afterSend(exit, sent, 3)).toBe(exit);
  });
});

describe("when a pair is offered", () => {
  it("is from V99, and not before it or while the version is unread", () => {
    expect(PAIRS_PROTOCOL).toBe(99);
    expect([null, 97, 98].map(offeredPairs)).toEqual([false, false, false]);
    expect([99, 100].map(offeredPairs)).toEqual([true, true]);
  });
});

describe("the legs a shape rests", () => {
  it("are a buy stop then a sell stop for a breakout, whatever the position", () => {
    for (const held of [0n, LONG, SHORT]) expect(pairLegs("breakout", held)?.map((l) => [l.side, l.kind, l.reduceOnly])).toEqual([["buy", "stop", false], ["sell", "stop", false]]);
  });

  it("are a take profit limit then a stop loss stop on the closing side, both reduce-only, for an exit", () => {
    expect(pairLegs("exit", LONG)?.map((l) => [l.name, l.side, l.kind, l.reduceOnly])).toEqual([["Take profit", "sell", "limit", true], ["Stop loss", "sell", "stop", true]]);
    expect(pairLegs("exit", SHORT)?.map((l) => [l.side, l.kind])).toEqual([["buy", "limit"], ["buy", "stop"]]);
  });

  it("are none for an exit with no position to exit", () => {
    expect(pairLegs("exit", 0n)).toBeNull();
    expect(checkPair(market, draft({ shape: "exit" }), 0n, null)).toBeNull();
  });

  it("are reached from below for a buy stop and a sell limit, and from above for a sell stop and a buy limit", () => {
    const reached = (side: "buy" | "sell", kind: "limit" | "stop") => reachedFromBelow({ side, kind, reduceOnly: false, name: "" });
    expect([reached("buy", "stop"), reached("sell", "limit"), reached("sell", "stop"), reached("buy", "limit")]).toEqual([true, true, false, false]);
  });
});

describe("a breakout", () => {
  it("is ready with a buy stop above the market price and a sell stop below it, and sends the legs in order", () => {
    const check = checkPair(market, draft(), 0n, limits(0));
    expect(check?.ready).toBe(true);
    expect(check && pairOrders(check)?.map((o) => [o.side, o.kind, o.price])).toEqual([["buy", "stop", q("101000")], ["sell", "stop", q("99000")]]);
    expect(check?.qty).toBe(q("0.1"));
  });

  it.each([["100000", "at the market price"], ["99000", "below it"]])("is stopped for a buy stop %s, %s, saying the price must be above", (price) => {
    const check = checkPair(market, draft({ prices: [price, "99000"] }), 0n, null);
    expect(check?.ready).toBe(false);
    expect(check?.priceProblems).toEqual(["The buy stop price must be above the market price. The market price is now 100,000.00, and a price at or below it would be executed at once and cancel the other order. Enter a higher price.", null]);
  });

  it.each([["100000"], ["101000"]])("is stopped for a sell stop at %s, saying the price must be below", (price) => {
    const check = checkPair(market, draft({ prices: ["101000", price] }), 0n, null);
    expect(check?.priceProblems[1]).toBe("The sell stop price must be below the market price. The market price is now 100,000.00, and a price at or above it would be executed at once and cancel the other order. Enter a lower price.");
    expect(check?.priceProblems[0]).toBeNull();
  });

  it("is stopped for a leg below the market's minimum order value at its price, as a single order is", () => {
    const check = checkPair(market, draft({ size: "0.00001" }), 0n, null);
    expect(check?.priceProblems).toEqual(["The minimum order value in this market is 100 USD.", "The minimum order value in this market is 100 USD."]);
  });

  it("holds a leg that only reduces a position to no minimum", () => {
    // Short 1: the buy stop reduces it, the sell stop grows it.
    const check = checkPair(market, draft({ size: "0.00001" }), SHORT, null);
    expect(check?.priceProblems[0]).toBeNull();
    expect(check?.priceProblems[1]).toBe("The minimum order value in this market is 100 USD.");
  });

  it("is judged against the minimum in USD for a market quoted in another currency", async () => {
    const eur = await quotedIn("eur", 100, "1.2");
    expect(checkPair(eur, draft({ size: "0.01", prices: ["101", "99"] }), 0n, null)?.priceProblems).toEqual([expect.stringContaining("minimum order value"), expect.stringContaining("minimum order value")]);
  });

  it("is stopped for a growing leg in a market quoted in another currency whose exchange rate is missing, saying so, and not for a leg that only reduces", async () => {
    const jpy = await quotedIn("jpy", 100, null);
    const check = checkPair(jpy, draft({ size: "10", prices: ["101", "99"] }), 0n, null);
    expect(check?.ready).toBe(false);
    expect(check?.priceProblems).toEqual([NO_FX_PRICE, NO_FX_PRICE]);
    // Short 20: the buy stop only reduces, so it needs no value; the sell stop grows and does.
    const mixed = checkPair(jpy, draft({ size: "10", prices: ["101", "99"] }), fixedFromInt(-20), null);
    expect(mixed?.priceProblems).toEqual([null, NO_FX_PRICE]);
  });

  it("asks for what is missing, saying nothing wrong of an empty field, and refuses a price that is not digits or not above zero", () => {
    const check = checkPair(market, draft({ size: "", prices: ["", "abc"] }), 0n, null);
    expect(check?.sizeProblems).toEqual(["Enter an order size."]);
    expect(check?.priceProblems).toEqual(["Enter the buy stop price.", "Enter the price in digits, such as 61250.50."]);
    expect(checkPair(market, draft({ prices: ["0", "99000"] }), 0n, null)?.priceProblems[0]).toBe("Enter a price above zero.");
    expect(checkPair(market, draft({ size: "1.5.2" }), 0n, null)?.sizeProblems).toEqual(["Enter the size in digits, such as 0.5 or 2.25."]);
  });
});

describe("a pair of exits", () => {
  it("is ready for a long with a take profit above the market price and a stop loss below it", () => {
    const check = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), LONG, null);
    expect(check?.ready).toBe(true);
    expect(check && pairOrders(check)?.map((o) => [o.side, o.kind, o.reduceOnly])).toEqual([["sell", "limit", true], ["sell", "stop", true]]);
  });

  it("is ready for a short with a take profit below the market price and a stop loss above it, and stopped the other way round", () => {
    expect(checkPair(market, draft({ shape: "exit", size: "1", prices: ["90000", "110000"] }), SHORT, null)?.ready).toBe(true);
    const wrong = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), SHORT, null);
    expect(wrong?.priceProblems).toEqual([expect.stringContaining("The take profit price must be below the market price."), expect.stringContaining("The stop loss price must be above the market price.")]);
  });

  it("is stopped for a size above the position, naming the position, and allowed at exactly the position", () => {
    const over = checkPair(market, draft({ shape: "exit", size: "1.000001", prices: ["110000", "90000"] }), LONG, null);
    expect(over?.sizeProblems).toEqual(["The size is larger than your BTC-USD position of 1.000000 contracts. An exit order cannot be larger than the position. Enter a smaller size."]);
    expect(over?.ready).toBe(false);
    expect(checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), LONG, null)?.sizeProblems).toEqual([]);
  });

  it("is stopped for a take profit above the market price on a long only while it lies above, so a limit at the price is stopped too", () => {
    expect(checkPair(market, draft({ shape: "exit", size: "1", prices: ["100000", "90000"] }), LONG, null)?.priceProblems[0]).toContain("must be above");
  });
});

describe("the working order places a pair takes", () => {
  it("are two: a pair is stopped with one place left and allowed with two, counting both legs against the tier's limit", () => {
    expect(checkPair(market, draft(), 0n, limits(24))?.pairProblem).toBe("Working order limit reached. Volume tier 0 allows up to 25 working orders at a time, and you have 24, but a pair needs two free places. Cancel working orders until two places are free, or trade more to reach a higher tier.");
    expect(checkPair(market, draft(), 0n, limits(23))?.pairProblem).toBeNull();
    expect(checkPair(market, draft(), 0n, limits(24))?.ready).toBe(false);
  });

  it("are left to the server where the tier names no limit or the limits are unread", () => {
    expect(checkPair(market, draft(), 0n, limits(500, null))?.pairProblem).toBeNull();
    expect(checkPair(market, draft(), 0n, null)?.pairProblem).toBeNull();
  });

  it("count a position's levels as the tier's limit does, and say so", () => {
    expect(checkPair(market, draft(), 0n, { ...limits(24), levelSlots: 2 })?.pairProblem).toContain("counting the take profit and stop loss on each position as one");
  });
});
