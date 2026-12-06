/** Tests for what the bets page offers: a side that can be bought, and a holding that can be sold back. */

import { describe, expect, it } from "vitest";

import type { BetHolding, BetStrike } from "./bets";
import { sellBackBlock, sideOffer } from "./bet-ticket";
import { fixedFromInt, parseFixed } from "./fixed";

const f = (text: string) => parseFixed(text) ?? 0n;
const STRIKE: BetStrike = { market: 11, strike: fixedFromInt(99_000), yes: { bid: f("0.6"), ask: f("0.636") }, no: { bid: f("0.364"), ask: f("0.4") }, tradable: true, reason: null, capacity: { yes: fixedFromInt(500), no: fixedFromInt(200) } };
const holding = (side: "yes" | "no", sellBack: string | null = "3"): BetHolding => ({ market: 11, underlying: "BTC-USD", strike: fixedFromInt(99_000), expiryMs: 9_000, side, contracts: fixedFromInt(5), paidPerContract: f("0.5"), sellBack: sellBack === null ? null : f(sellBack), payoutIfWins: fixedFromInt(5) });

describe("sideOffer", () => {
  it("offers each side at its ask, up to what the house still takes of it", () => {
    expect(sideOffer(STRIKE, "yes", undefined, "BTC-USD")).toEqual({ open: true, price: f("0.636"), capacity: fixedFromInt(500) });
    expect(sideOffer(STRIKE, "no", holding("no"), "BTC-USD")).toEqual({ open: true, price: f("0.4"), capacity: fixedFromInt(200) });
  });

  it("offers neither side of a question that takes no bet, a reduce-only one included, nor one with no price", () => {
    expect(sideOffer({ ...STRIKE, tradable: false, reason: "past_cutoff" }, "yes", undefined, "BTC-USD")).toEqual({ open: false, why: "This question has closed, and nothing can be bought or sold until it settles." });
    expect(sideOffer({ ...STRIKE, tradable: false, reason: "reduce_only", capacity: null }, "no", undefined, "BTC-USD")).toEqual({ open: false, why: "Only sales of bets already held are accepted at the moment." });
    expect(sideOffer({ ...STRIKE, yes: null, no: null }, "yes", undefined, "BTC-USD")).toEqual({ open: false, why: "This question cannot be priced at the moment." });
  });

  it("does not offer the side opposite a holding, whose buy would sell the holding back", () => {
    expect(sideOffer(STRIKE, "yes", holding("no"), "BTC-USD")).toEqual({ open: false, why: "You hold No contracts on this question. Sell them back before you buy Yes." });
    expect(sideOffer(STRIKE, "no", holding("yes"), "BTC-USD")).toEqual({ open: false, why: "You hold Yes contracts on this question. Sell them back before you buy No." });
  });

  it("does not offer a side the house takes no more of", () => {
    expect(sideOffer({ ...STRIKE, capacity: { yes: 0n, no: fixedFromInt(1) } }, "yes", undefined, "BTC-USD")).toEqual({ open: false, why: "The house has reached its limit for Yes on this question." });
  });
});

describe("sellBackBlock", () => {
  it("lets a holding be sold back while its question takes orders or only sales", () => {
    expect(sellBackBlock(holding("yes"), STRIKE)).toBeNull();
    expect(sellBackBlock(holding("yes"), { ...STRIKE, tradable: false, reason: "reduce_only" })).toBeNull();
  });

  it("holds it past the cut-off, without a price, and before its question has been read", () => {
    expect(sellBackBlock(holding("no"), { ...STRIKE, tradable: false, reason: "past_cutoff" })).toBe("This question has closed, and nothing can be bought or sold until it settles.");
    expect(sellBackBlock(holding("no", null), STRIKE)).toBe("This question cannot be priced at the moment.");
    expect(sellBackBlock(holding("yes"), undefined)).toBe("The current price of this bet is not yet available.");
  });
});
