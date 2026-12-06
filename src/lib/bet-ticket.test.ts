/** Tests for what the bets page offers: a side that can be bought, and a holding that can be sold back. */

import { describe, expect, it } from "vitest";

import type { BetHolding, BetStrike } from "./bets";
import { knownQty, pendingStands, sellBackBlock, sideOffer, standingFills, withFill, type PendingFill } from "./bet-ticket";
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
  // A fill answered when two account reads had started: the third read is the first that holds it.
  const fill = { account: "0xabc", market: 11, held: fixedFromInt(5), seq: 40, after: 2 };

  it("stands for its account until a read started after its reply is on screen, however long that takes, whatever the read holds", () => {
    expect(pendingStands(fill, ME, null)).toBe(true);
    expect(pendingStands(fill, ME, 2)).toBe(true);
    expect(pendingStands(fill, ME, 3)).toBe(false);
    expect(pendingStands(fill, "0xdef", 1)).toBe(false);
    expect(pendingStands(fill, null, 1)).toBe(false);
  });

  it("keeps one fill a question, the later command's, so a reply that arrives late does not undo a later fill", () => {
    const second = { account: "0xabc", market: 12, held: fixedFromInt(-3), seq: 41, after: 2 };
    const fills = withFill(withFill([], fill), second);
    expect(fills).toEqual([fill, second]);
    const later = { ...fill, held: fixedFromInt(8), seq: 42, after: 3 };
    expect(withFill(fills, later)).toEqual([second, later]);
    expect(withFill(withFill(fills, later), { ...fill, seq: 39 })).toEqual([second, later]);
    // Another account's fills do not stand for this one.
    expect(standingFills([...fills, { ...fill, account: "0xdef" }], ME, 1)).toEqual(fills);
  });

  it("is what the account holds in its question while it stands, so the other side of a fresh Yes is not offered", () => {
    expect(knownQty(11, [], [fill])).toBe(fixedFromInt(5));
    expect(knownQty(12, [], [fill])).toBe(0n);
    expect(knownQty(11, [holding("no")], [])).toBe(fixedFromInt(-5));
    expect(sideOffer(STRIKE, "no", knownQty(11, [], [fill]), "BTC-USD")).toEqual({ open: false, why: "You hold Yes contracts on this question. Sell them back before you buy No." });
  });

  it("holds both sides of a question whose order may have run with no answer, which every later fill there follows", () => {
    const unknown = { account: "0xabc", market: 11, held: null, seq: null, after: 3 };
    expect(knownQty(11, [holding("yes")], [unknown])).toBeNull();
    const why = "The result of your last order on this question is not yet known, so no bet can be placed on it until your account has been updated.";
    expect([sideOffer(STRIKE, "yes", null, "BTC-USD"), sideOffer(STRIKE, "no", null, "BTC-USD")]).toEqual([{ open: false, why }, { open: false, why }]);
    expect(withFill([fill], unknown)).toEqual([unknown]);
    const answered = { ...fill, seq: 45, after: 4 };
    expect(withFill([unknown], answered)).toEqual([answered]);
  });

  /** One step of a page that shares its fills between both panels: what the question offers, and the fills left, once a read is on screen. */
  const onScreen = (fills: readonly PendingFill[], read: { serial: number; holdings: BetHolding[] }) => {
    const standing = standingFills(fills, ME, read.serial);
    const held = knownQty(11, read.holdings, standing);
    return { standing, held, no: sideOffer(STRIKE, "no", held, "BTC-USD").open, yes: sideOffer(STRIKE, "yes", held, "BTC-USD").open };
  };
  const five = [holding("yes")];

  it("holds a buy made after a sale back, when a read that crossed the buy shows only the sale", () => {
    // Read 1 shows 5 Yes. The sale back fills to nothing; the read its stream frame starts, read 2, is under way when the buy of 2 Yes fills.
    let fills = withFill([], { account: "0xabc", market: 11, held: 0n, seq: 50, after: 1 });
    expect(onScreen(fills, { serial: 1, holdings: five })).toMatchObject({ held: 0n });
    fills = withFill(fills, { account: "0xabc", market: 11, held: fixedFromInt(2), seq: 51, after: 2 });
    // Read 2 lands holding nothing: the buy still stands, so the page knows of 2 Yes and does not offer No.
    expect(onScreen(fills, { serial: 2, holdings: [] })).toMatchObject({ held: fixedFromInt(2), no: false, yes: true });
    // Read 3, started after the buy's reply, holds it, and nothing is held back any more.
    const settled = onScreen(fills, { serial: 3, holdings: [{ ...holding("yes"), contracts: fixedFromInt(2) }] });
    expect(settled).toMatchObject({ standing: [], held: fixedFromInt(2), no: false, yes: true });
  });

  it("lets go of a sale back once a buy back to the same size has been read, so the holding is not hidden for good", () => {
    // Read 1 shows 5 Yes; the sale back and a buy of 5 Yes fill while the reads fail.
    let fills = withFill([], { account: "0xabc", market: 11, held: 0n, seq: 60, after: 1 });
    fills = withFill(fills, { account: "0xabc", market: 11, held: fixedFromInt(5), seq: 61, after: 1 });
    expect(onScreen(fills, { serial: 1, holdings: five })).toMatchObject({ held: fixedFromInt(5), no: false });
    // The sale's hold is gone with the buy's fill, and the first read that holds the buy shows the 5 Yes with nothing held.
    expect(fills.some((held) => held.held === 0n)).toBe(false);
    expect(onScreen(fills, { serial: 4, holdings: five })).toMatchObject({ standing: [], held: fixedFromInt(5), no: false, yes: true });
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
