import { describe, expect, it } from "vitest";

import type { NoteTermsWire, NotesView } from "./engine/notes-types";
import { fixedFromInt, parseFixed } from "./fixed";
import { AMOUNT_HINT, boostBpsOf, decodeHolding, describeWaiting, EMPTY_REDEEM, formatMultiple, formatNotice, formatValueShare, ownRedemption, plainAmount, rateBpsOf, redeemDraftProblem, redeemProblem, redeemRequestOf, standingOf, subscribeLimit, subscribeProblem, takesWhole, wholeDraft } from "./notes-view";

const TERMS: NoteTermsWire = { coupon_bps: 500, tier_boosts_bps: [0, 1_000, 2_500], coverage_bps: 30_000, redemption_notice_ms: 2_419_200_000, cut_notice_ms: 3_024_000_000 };
const view = (over: Partial<NotesView> = {}): NotesView => ({
  terms: TERMS, claims: "1000", value: "1", notes_value: "1000", nav: "20000000", junior_nav: "19999000", capacity: "60000000", available: "59999000", holders: 1, queued: 0, queue: [], ...over,
});

describe("standingOf", () => {
  it("is closed while the terms are absent or the capacity multiple is zero, and says so even with capacity left", () => {
    expect(standingOf(view({ terms: null }))).toBe("closed");
    expect(standingOf(view({ terms: { ...TERMS, coverage_bps: 0 }, available: "5000" }))).toBe("closed");
  });

  it("is full while the notes are open and none is left, and open otherwise", () => {
    expect(standingOf(view({ available: "0" }))).toBe("full");
    expect(standingOf(view({ available: "0.000000001" }))).toBe("open");
  });
});

describe("the coupon", () => {
  it("raises the coupon by the volume tier's boost, a tier past the list taking its last, and rounds the rate down", () => {
    expect([0, 1, 2, 7].map((tier) => boostBpsOf(TERMS, tier))).toEqual([0, 1_000, 2_500, 2_500]);
    expect([0, 1, 2, 7].map((tier) => rateBpsOf(TERMS, tier))).toEqual([500, 550, 625, 625]);
    expect(rateBpsOf({ ...TERMS, coupon_bps: 333, tier_boosts_bps: [150] }, 0)).toBe(337);
    expect(rateBpsOf({ ...TERMS, tier_boosts_bps: [] }, 3)).toBe(500);
  });
});

describe("figures", () => {
  it("states the capacity multiple without trailing zeros", () => {
    expect([30_000, 25_000, 12_345, 5_000, 0].map(formatMultiple)).toEqual(["3", "2.5", "1.2345", "0.5", "0"]);
  });

  it("states a note's value as a percentage of its claim, rounded down", () => {
    expect(formatValueShare(view({ value: "1" }))).toBe("100.00%");
    expect(formatValueShare(view({ value: "0.62559" }))).toBe("62.55%");
    expect(formatValueShare(view({ value: "0" }))).toBe("0.00%");
  });

  it("states a notice in days, and in the minutes of the simulated server's", () => {
    expect([2_419_200_000, 180_000].map(formatNotice)).toEqual(["28 days", "3 minutes"]);
  });
});

describe("ownRedemption", () => {
  it("finds the account's redemption whatever the case of the address, and none for another account or beyond the list", () => {
    const queue = [{ ticket: 4, account: "0xAbC", amount: "50", due: 9, whole: false }];
    expect(ownRedemption(view({ queue }), "0xabc")?.ticket).toBe(4);
    expect(ownRedemption(view({ queue }), "0xdef")).toBeNull();
    expect(ownRedemption(view(), "0xabc")).toBeNull();
  });
});

describe("subscription checks", () => {
  const limit = subscribeLimit(fixedFromInt(500), view({ available: "300" }));
  it("limits a subscription to the smaller of withdrawable cash and the capacity left", () => {
    expect(limit).toBe(fixedFromInt(300));
    expect(subscribeLimit(fixedFromInt(100), view({ available: "300" }))).toBe(fixedFromInt(100));
  });

  it("says why an amount cannot be subscribed, and nothing for one that can", () => {
    expect(subscribeProblem(null, "", limit)).toBeNull();
    expect(subscribeProblem(null, "1,5", limit)).toBe(AMOUNT_HINT);
    expect(subscribeProblem(null, "0", limit)).toBe("Enter an amount above zero.");
    expect(subscribeProblem(fixedFromInt(9), "9", limit)).toBe("The minimum subscription is 10 USDC.");
    expect(subscribeProblem(fixedFromInt(10), "10", limit)).toBeNull();
    expect(subscribeProblem(fixedFromInt(300), "300", limit)).toBeNull();
    expect(subscribeProblem(fixedFromInt(301), "301", limit)).toMatch(/^You can subscribe at most \$300\.00 at the moment/);
  });
});

describe("redemption checks", () => {
  const claim = fixedFromInt(1_000);
  it("allows less than 10 USDC only as the whole holding, and nothing above the holding", () => {
    expect(redeemProblem(fixedFromInt(5), "5", claim)).toBe("The minimum redemption is 10 USDC, unless you redeem your whole holding.");
    expect(redeemProblem(fixedFromInt(5), "5", fixedFromInt(5))).toBeNull();
    expect(redeemProblem(fixedFromInt(1_001), "1001", claim)).toBe("The amount is more than your holding. To redeem all of it, press All.");
    expect(redeemProblem(null, "x", claim)).toBe(AMOUNT_HINT);
    expect(redeemProblem(null, "0.00", claim)).toBe("Enter an amount above zero.");
    expect(redeemProblem(fixedFromInt(10), "10", claim)).toBeNull();
  });

  it("signs a typed amount of at least the holding as the whole claim", () => {
    expect(takesWhole(fixedFromInt(1_000), claim)).toBe(true);
    expect(takesWhole(fixedFromInt(999), claim)).toBe(false);
  });
});

describe("describeWaiting", () => {
  it("names the date and each figure a waiting change moves, and no other", () => {
    const next = { ...TERMS, coupon_bps: 400, coverage_bps: 20_000, redemption_notice_ms: 3_024_000_000 };
    expect(describeWaiting(TERMS, { terms: next, applies_at: Date.UTC(2026, 11, 30, 8) })).toEqual([
      "A change to the terms of the notes, approved by a vote, applies on 2026-12-30 08:00 UTC.",
      "The coupon changes from 5.00% to 4.00% a year.",
      "The capacity of the notes changes from 3 to 2 times the house's own equity.",
      "The notice before a redemption is paid changes from 28 days to 35 days.",
    ]);
  });

  it("names a change of the tier boosts", () => {
    expect(describeWaiting(TERMS, { terms: { ...TERMS, tier_boosts_bps: [0, 500] }, applies_at: 0 })[1]).toBe("The boosts that volume tiers add to the coupon change from Tier 0: +0.00% of the coupon, Tier 1: +10.00% of the coupon, Tier 2: +25.00% of the coupon to Tier 0: +0.00% of the coupon, Tier 1: +5.00% of the coupon.");
    expect(describeWaiting({ ...TERMS, tier_boosts_bps: [] }, { terms: { ...TERMS, tier_boosts_bps: [100] }, applies_at: 0 })[1]).toBe("The boosts that volume tiers add to the coupon change from none to Tier 0: +1.00% of the coupon.");
  });
});

describe("decodeHolding", () => {
  it("reads the account read's holding, and nothing for an account that holds none or a malformed figure", () => {
    expect(decodeHolding({ claim: "1000.5", accrued_to: 9, value: "900", redeeming: "0" })).toEqual({ claim: fixedFromInt(1_000) + 500_000_000n, accruedTo: 9, value: fixedFromInt(900), redeeming: 0n });
    expect(decodeHolding(undefined)).toBeUndefined();
    expect(decodeHolding({ claim: "x", accrued_to: 9, value: "900", redeeming: "0" })).toBeUndefined();
    expect(decodeHolding({ claim: "1", accrued_to: 1.5, value: "1", redeeming: "0" })).toBeUndefined();
  });
});

describe("the redemption field", () => {
  const claim = fixedFromInt(400) + 54_794_520n;

  it("fills All with the claim at the engine's nine places, so that no digit of it is cut", () => {
    expect(plainAmount(claim)).toBe("400.05479452");
    expect(plainAmount(fixedFromInt(1_000))).toBe("1000");
    expect(plainAmount(fixedFromInt(1_000) + 1n)).toBe("1000.000000001");
    expect(wholeDraft(claim)).toEqual({ text: "400.05479452", whole: true });
  });

  it("signs the whole claim, as it stands, for All, and for an amount that reaches it, whatever the amount says", () => {
    expect(redeemRequestOf(wholeDraft(claim), parseFixedText("400.05479452"), claim)).toEqual({ amount: claim, whole: true });
    // The claim has grown since All was pressed: the amount sent is the claim now, not the text.
    expect(redeemRequestOf(wholeDraft(claim), parseFixedText("400.05479452"), claim + 5n)).toEqual({ amount: claim + 5n, whole: true });
    expect(redeemRequestOf(EMPTY_REDEEM, claim, claim)).toEqual({ amount: claim, whole: true });
  });

  it("signs an amount within the engine's input limit for a whole holding whose claim has grown past it, still as the whole holding", () => {
    const grown = fixedFromInt(1_000_000_000) + 54_794_520n;
    expect(redeemRequestOf(wholeDraft(grown), parseFixedText(plainAmount(grown)), grown)).toEqual({ amount: fixedFromInt(1_000_000_000), whole: true });
    expect(redeemRequestOf(EMPTY_REDEEM, grown, grown)).toEqual({ amount: fixedFromInt(1_000_000_000), whole: true });
    expect(redeemRequestOf(wholeDraft(fixedFromInt(1_000_000_000)), null, fixedFromInt(1_000_000_000))).toEqual({ amount: fixedFromInt(1_000_000_000), whole: true });
    expect(redeemDraftProblem(wholeDraft(grown), parseFixedText(plainAmount(grown)), grown)).toBeNull();
  });

  it("signs a smaller amount as the part it names, and nothing for a field that names none", () => {
    expect(redeemRequestOf({ text: "100", whole: false }, fixedFromInt(100), claim)).toEqual({ amount: fixedFromInt(100), whole: false });
    expect(redeemRequestOf(EMPTY_REDEEM, null, claim)).toBeNull();
  });

  it("checks no amount for the whole holding, even one under 10 USDC, and checks a typed one", () => {
    const small = fixedFromInt(1) + 530_000_000n;
    expect(redeemDraftProblem(wholeDraft(small), small, small)).toBeNull();
    expect(redeemDraftProblem({ text: "1.5", whole: false }, parseFixedText("1.5"), small)).toBe("The minimum redemption is 10 USDC, unless you redeem your whole holding.");
  });
});

function parseFixedText(text: string): bigint {
  const value = parseFixed(text);
  if (value === null) throw new Error(`not an amount: ${text}`);
  return value;
}
