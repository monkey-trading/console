/** Tests for what the bets page offers: a side that can be bought, and a holding that can be sold back. */

import { describe, expect, it } from "vitest";

import type { BetHolding, BetStrike } from "./bets";
import { knownQty, pendingStands, sellBackBlock, sideOffer, standingFills, withFill } from "./bet-ticket";
import { fixedFromInt, parseFixed } from "./fixed";

const f = (text: string) => parseFixed(text) ?? 0n;
const STRIKE: BetStrike = { market: 11, strike: fixedFromInt(99_000), yes: { bid: f("0.6"), ask: f("0.636") }, no: { bid: f("0.364"), ask: f("0.4") }, tradable: true, reason: null, capacity: { yes: fixedFromInt(500), no: fixedFromInt(200) } };
const holding = (side: "yes" | "no", sellBack: string | null = "3"): BetHolding => ({ market: 11, underlying: "BTC-USD", strike: fixedFromInt(99_000), expiryMs: 9_000, side, contracts: fixedFromInt(5), paidPerContract: f("0.5"), sellBack: sellBack === null ? null : f(sellBack), payoutIfWins: fixedFromInt(5) });

describe("sideOffer", () => {
  it("offers each side at its ask, up to what the house still takes of it, a holding of the same side included", () => {
    expect(sideOffer(STRIKE, "yes", 0n, "BTC-USD")).toEqual({ open: true, price: f("0.636"), capacity: fixedFromInt(500) });
    expect(sideOffer(STRIKE, "no", fixedFromInt(-5), "BTC-USD")).toEqual({ open: true, price: f("0.4"), capacity: fixedFromInt(200) });
  });

  it("offers neither side of a question that takes no bet, a reduce-only one included, nor one with no price", () => {
    expect(sideOffer({ ...STRIKE, tradable: false, reason: "past_cutoff" }, "yes", 0n, "BTC-USD")).toEqual({ open: false, why: "This question has closed, and nothing can be bought or sold until it settles." });
    expect(sideOffer({ ...STRIKE, tradable: false, reason: "reduce_only", capacity: null }, "no", 0n, "BTC-USD")).toEqual({ open: false, why: "Only sales of bets already held are accepted at the moment." });
    expect(sideOffer({ ...STRIKE, yes: null, no: null }, "yes", 0n, "BTC-USD")).toEqual({ open: false, why: "This question cannot be priced at the moment." });
  });

  it("does not offer the side opposite a holding, whose buy would sell the holding back", () => {
    expect(sideOffer(STRIKE, "yes", fixedFromInt(-5), "BTC-USD")).toEqual({ open: false, why: "You hold No contracts on this question. Sell them back before you buy Yes." });
    expect(sideOffer(STRIKE, "no", fixedFromInt(1), "BTC-USD")).toEqual({ open: false, why: "You hold Yes contracts on this question. Sell them back before you buy No." });
  });

  it("does not offer a side the house takes no more of", () => {
    expect(sideOffer({ ...STRIKE, capacity: { yes: 0n, no: fixedFromInt(1) } }, "yes", 0n, "BTC-USD")).toEqual({ open: false, why: "The house has reached its limit for Yes on this question." });
  });
});

describe("a fill the account read does not show yet", () => {
  const ME = "0xAbC";
  const pending = { account: "0xabc", market: 11, before: 0n, held: fixedFromInt(5) };

  it("stands for its account until the read moves from what it held when the order was sent, however long that takes", () => {
    expect(pendingStands(pending, ME, [])).toBe(true);
    expect(pendingStands(pending, ME, [holding("yes")])).toBe(false);
    expect(pendingStands({ ...pending, before: fixedFromInt(5), held: fixedFromInt(8) }, ME, [holding("yes")])).toBe(true);
    expect(pendingStands(pending, "0xdef", [])).toBe(false);
    expect(pendingStands(pending, null, [])).toBe(false);
  });

  it("keeps each question's fill on its own, so a fill on one question never releases another's", () => {
    const second = { account: "0xabc", market: 12, before: 0n, held: fixedFromInt(-3) };
    const fills = withFill(withFill([], pending), second);
    expect(fills).toEqual([pending, second]);
    // The read shows the second fill: the first still stands.
    const read = [{ ...holding("no"), market: 12, contracts: fixedFromInt(3) }];
    expect(standingFills(fills, ME, read)).toEqual([pending]);
    // A later fill on the same question takes the earlier one's place.
    expect(withFill(fills, { ...pending, held: fixedFromInt(8) })).toEqual([second, { ...pending, held: fixedFromInt(8) }]);
    // Another account's fills do not stand for this one.
    expect(standingFills([...fills, { ...pending, account: "0xdef" }], ME, [])).toEqual(fills);
  });

  it("is what the account holds in its question while it stands, so the other side of a fresh Yes is not offered", () => {
    expect(knownQty(11, [], [pending])).toBe(fixedFromInt(5));
    expect(knownQty(12, [], [pending])).toBe(0n);
    expect(knownQty(11, [holding("no")], [])).toBe(fixedFromInt(-5));
    expect(sideOffer(STRIKE, "no", knownQty(11, [], [pending]), "BTC-USD")).toEqual({ open: false, why: "You hold Yes contracts on this question. Sell them back before you buy No." });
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
