/** Tests for bets in words: the question, the expiry's name, a question that cannot be bet on, the ticket's problems, the engine's refusals and the history's lines. */

import { describe, expect, it } from "vitest";

import type { BinaryEvent, BinaryUntradable } from "./engine/binary-types";
import type { HistoryEvent } from "./engine/types";
import { betHistoryLines, betQuestion, cutoffText, describeBetEvent, describeBetFill, describeBetProblem, describeBetRefusal, describeBetRequest, describeMaxLoss, expiryName, formatBetAmount, formatBetBound, formatBetPrice, formatStrike, lastOrderOn, untradableText } from "./bet-words";
import { fixedFromInt, parseFixed } from "./fixed";

const f = (text: string) => parseFixed(text) ?? 0n;
// Monday 7 December 2026 and Friday 11 December 2026, each at 08:00 UTC.
const MONDAY_8 = Date.UTC(2026, 11, 7, 8);
const FRIDAY_8 = Date.UTC(2026, 11, 11, 8);
const ME = "0xabc";

describe("the question", () => {
  it("names the asset, the strike in whole dollars or with cents, and the expiry's time and day in UTC", () => {
    expect(betQuestion("BTC-USD", fixedFromInt(100_000), MONDAY_8)).toBe("Will BTC settle at or above $100,000 at 08:00 UTC on 7 December?");
    expect(betQuestion("ETH-USD", f("2612.5"), FRIDAY_8)).toBe("Will ETH settle at or above $2,612.50 at 08:00 UTC on 11 December?");
  });

  it("is what a wallet asked to confirm a bet reads", () => {
    expect(describeBetRequest("buy", "yes", fixedFromInt(5), f("0.423"), "BTC-USD", fixedFromInt(100_000), MONDAY_8)).toBe("buy 5 Yes contracts at $0.423 each on whether BTC will settle at or above $100,000 at 08:00 UTC on 7 December");
    expect(describeBetRequest("sell", "no", fixedFromInt(1), f("0.6"), "ETH-USD", fixedFromInt(2_600), FRIDAY_8)).toBe("sell back 1 No contract at $0.600 each on whether ETH will settle at or above $2,600 at 08:00 UTC on 11 December");
  });
});

describe("figures", () => {
  it("shows a price to the tenth of a cent and a strike as dollars, an averaged price rounded up so it never shows less than was paid", () => {
    expect(formatBetPrice(f("0.4"))).toBe("$0.400");
    expect([formatBetPrice(f("0.423666666"), true), formatBetPrice(f("0.423"), true), formatBetPrice(f("0.423666666"))]).toEqual(["$0.424", "$0.423", "$0.423"]);
    expect(formatStrike(fixedFromInt(1_234_567))).toBe("$1,234,567");
  });

  it("shows an amount to the tenth of a cent, cents where that is all it has, truncated or, for a figure that must not understate, rounded up", () => {
    expect([formatBetAmount(f("4.23")), formatBetAmount(f("2.115")), formatBetAmount(f("2.1159")), formatBetAmount(f("2.1151"), true), formatBetAmount(f("2.115"), true), formatBetAmount(fixedFromInt(1_250))]).toEqual(["$4.23", "$2.115", "$2.115", "$2.116", "$2.115", "$1,250.00"]);
  });

  it("shows a bound as an amount a contract, and says the most a bet can lose with it, rounded up", () => {
    expect([formatBetBound(25), formatBetBound(50), formatBetBound(5)]).toEqual(["$0.0025", "$0.005", "$0.0005"]);
    expect(describeMaxLoss(25, f("4.2555"))).toBe("Your order is filled at no more than $0.0025 a contract above the price shown, or it is refused, so you cannot lose more than $4.256 on this bet.");
  });

  it("names a daily by its date and a weekly by its weekday too", () => {
    expect(expiryName("daily", MONDAY_8)).toBe("Daily, 7 December 08:00 UTC");
    expect(expiryName("weekly", FRIDAY_8)).toBe("Weekly, Friday 11 December 08:00 UTC");
  });
});

describe("cutoffText", () => {
  it("names the cut-off from the expiry's own, so a moved cut-off is said as it is", () => {
    const at = MONDAY_8 - 3 * 3_600_000;
    expect(cutoffText(MONDAY_8, MONDAY_8 - 45 * 60_000, at)).toBe("Bets close in 2 hours and 15 minutes, 45 minutes before expiry. Nothing on this expiry can be bought or sold from then until it settles.");
    expect(cutoffText(MONDAY_8, MONDAY_8 - 3_600_000, at)).toBe("Bets close in 2 hours, 1 hour before expiry. Nothing on this expiry can be bought or sold from then until it settles.");
    expect(cutoffText(MONDAY_8, MONDAY_8 - 45 * 60_000, MONDAY_8 - 45 * 60_000)).toBe("Bets on this expiry have closed and will settle at expiry.");
  });
});

describe("lastOrderOn", () => {
  it("names the question in a sentence of its own, before the error's own sentences, unchanged", () => {
    expect(lastOrderOn("Will BTC settle at or above $100,000 at 08:00 UTC on 7 December?", describeBetRefusal("the price is more than the account's withdrawable cash"))).toBe("Your last order was on the question “Will BTC settle at or above $100,000 at 08:00 UTC on 7 December?”. Insufficient funds. The cost of this bet is more than the cash available in your account.");
  });
});

describe("untradableText", () => {
  it("says why each reason holds the question", () => {
    const reasons: BinaryUntradable[] = ["past_cutoff", "no_level", "stale_level", "no_index", "no_quote", "reduce_only"];
    expect(reasons.map((reason) => untradableText(reason, "ETH-USD"))).toEqual([
      "This question has closed, and nothing can be bought or sold until it settles.",
      "Prices for this question are temporarily unavailable.",
      "Prices for this question are temporarily unavailable.",
      "The ETH-USD price feed is unavailable, so this question cannot be priced.",
      "This question cannot be priced at the moment.",
      "Only sales of bets already held are accepted at the moment.",
    ]);
  });
});

describe("describeBetProblem", () => {
  it("asks for whole contracts, names the contracts left or that none are, and the cost against the cash", () => {
    expect(describeBetProblem({ kind: "contracts" })).toBe("Enter a whole number of contracts, at least one.");
    expect(describeBetProblem({ kind: "capacity", max: fixedFromInt(1_200) })).toBe("The house can take at most 1,200 more contracts on this side of the question. Please enter a smaller number.");
    expect(describeBetProblem({ kind: "capacity", max: fixedFromInt(1) })).toBe("The house can take at most 1 more contract on this side of the question. Please enter a smaller number.");
    expect(describeBetProblem({ kind: "capacity", max: 0n })).toBe("The house has reached its limit for this side of the question, so no more contracts can be bought.");
    expect(describeBetProblem({ kind: "cash", cost: f("2.505"), available: f("2.5") })).toBe("Insufficient funds. These contracts cost $2.505, but you can spend at most $2.50 at the moment, which is the cash you could withdraw.");
    expect(describeBetProblem({ kind: "cash", cost: fixedFromInt(50), available: f("12.5") })).toBe("Insufficient funds. These contracts cost $50.00, but you can spend at most $12.50 at the moment, which is the cash you could withdraw.");
  });
});

describe("describeBetRefusal", () => {
  // Each reason as the engine words it (`crates/core/src/binary/order.rs`, `caps.rs` and `quote.rs` at V107): a change of the engine's wording fails here, not on the page.
  it.each([
    ["past the cut-off: nothing trades until settlement", "This question has closed, so your order was not accepted. Nothing can be bought or sold on it until it settles."],
    ["the volatility level is stale", "Prices for this question are temporarily unavailable, so your order was not accepted. Please try again shortly."],
    ["no volatility level has been set", "Prices for this question are temporarily unavailable, so your order was not accepted. Please try again shortly."],
    ["the series' model is gone", "Prices for this question are temporarily unavailable, so your order was not accepted. Please try again shortly."],
    ["the underlying has no index", "The price feed for this market is unavailable, so your order was not accepted. Please try again once prices resume."],
    ["no quote: SpreadTooWide", "This question cannot be priced at the moment, so your order was not accepted. Please try again shortly."],
    ["no quote: Domain", "This question cannot be priced at the moment, so your order was not accepted. Please try again shortly."],
    ["the quote moved past the bound", "The price changed before your order reached the server, so it was not accepted. Check the new price and try again."],
    ["a sell does not turn yes into no, nor a buy no into yes: close first", "This order would turn your Yes contracts into No contracts, or the reverse. Sell back the contracts you hold first."],
    ["only a reduction is taken", "Only sales of bets you already hold are accepted at the moment, so new bets cannot be placed."],
    ["the price is more than the account's withdrawable cash", "Insufficient funds. The cost of this bet is more than the cash available in your account."],
    ["the strike's payout ceiling is reached", "The house has reached its limit on this question. Please try a smaller number of contracts."],
    ["the strike's share of the house's capital is reached", "The house has reached its limit on this question. Please try a smaller number of contracts."],
    ["the expiry's share of the house's capital is reached", "The house has reached its limit on bets for this expiry. Please try a smaller number of contracts."],
    ["a binary is bought in whole contracts of at least one", "Enter a whole number of contracts, at least one."],
  ])("words the engine's %j", (reason, words) => {
    expect(describeBetRefusal(reason)).toBe(words);
  });

  it("reads a reason it does not know as a sentence of its own", () => {
    expect(describeBetRefusal("something new.")).toBe("This bet cannot be placed. Something new.");
  });
});

describe("describeBetFill", () => {
  it("tells a buy that added to the side bought as bought, from the fill alone", () => {
    expect(describeBetFill("yes", fixedFromInt(5), fixedFromInt(5))).toBe("Bought 5 Yes contracts.");
    expect(describeBetFill("no", fixedFromInt(1), fixedFromInt(-3))).toBe("Bought 1 No contract.");
    // A buy after a sale back the account read does not show yet: what the fill holds is all the line reads.
    expect(describeBetFill("yes", fixedFromInt(2), fixedFromInt(2))).toBe("Bought 2 Yes contracts.");
  });

  it("tells a buy that reduced a holding of the other side, which the page had not yet read, as a sale back of it", () => {
    expect(describeBetFill("no", fixedFromInt(3), fixedFromInt(2))).toBe("Your order sold back 3 Yes contracts you held on this question.");
    expect(describeBetFill("yes", fixedFromInt(2), 0n)).toBe("Your order sold back 2 No contracts you held on this question.");
  });
});

describe("describeBetEvent", () => {
  const filled = (side: "buy" | "sell", qty: string, price: string, cash: string, held: string): Extract<BinaryEvent, { type: "binary_filled" }> => ({ type: "binary_filled", account: ME, market: 11, side, qty, price, cash, held });
  const payout = (qty: string, paid: string): Extract<BinaryEvent, { type: "binary_payout" }> => ({ type: "binary_payout", account: ME, market: 11, qty, payout: paid });

  it("says a bought bet's side, contracts and price, a no at one less the yes price", () => {
    expect(describeBetEvent(filled("buy", "5", "0.423", "-2.115", "5"))).toBe("Bet bought: 5 Yes contracts at $0.423 each, $2.115 paid");
    expect(describeBetEvent(filled("sell", "1", "0.6", "-0.4", "-1"))).toBe("Bet bought: 1 No contract at $0.400 each, $0.40 paid");
    expect(describeBetEvent(filled("buy", "2", "0.45", "-0.9", "7"))).toBe("Bet bought: 2 Yes contracts at $0.450 each, $0.90 paid");
  });

  it("says a sale back's side, contracts and what it received", () => {
    expect(describeBetEvent(filled("sell", "3", "0.4", "1.2", "2"))).toBe("Bet sold back: 3 Yes contracts at $0.400 each, $1.20 received");
    expect(describeBetEvent(filled("buy", "4", "0.7", "1.2", "0"))).toBe("Bet sold back: 4 No contracts at $0.300 each, $1.20 received");
  });

  it("says a settled holding won 1 a contract, lost, or was cancelled and refunded what was paid", () => {
    expect(describeBetEvent(payout("6", "6"))).toBe("Bet won: 6 Yes contracts, $6.00 received");
    expect(describeBetEvent(payout("-2", "0"))).toBe("Bet lost: 2 No contracts, nothing paid");
    expect(describeBetEvent(payout("3", "1.269"))).toBe("Bet cancelled: 3 Yes contracts, the price paid of $1.269 refunded in full");
    // 1 Yes at $0.423 and 2 at $0.424 average down to 0.423666666 a contract, which the refund repays: what was paid, $1.271, is shown.
    expect(describeBetEvent(payout("3", "1.270999998"))).toBe("Bet cancelled: 3 Yes contracts, the price paid of $1.271 refunded in full");
    // 1 Yes at $0.423 and 1 at $0.424 average to $0.4235; with one sold back, the other's refund lies between tenths and is not shown above it.
    expect(describeBetEvent(payout("1", "0.4235"))).toBe("Bet cancelled: 1 Yes contract, the price paid of $0.423 refunded in full");
    // A shortfall of the engine's rounding is rounded up only while it is under a base unit a contract.
    expect(describeBetEvent(payout("2", "0.845999998"))).toBe("Bet cancelled: 2 Yes contracts, the price paid of $0.845 refunded in full");
  });

  describe("naming the question", () => {
    const question = { underlying: 1, underlying_symbol: "BTC-USD", kind: "daily" as const, strike: "100000", expiry_ms: MONDAY_8, listed: "12:3", market: 11 };
    const asks = "on whether BTC will settle at or above $100,000 at 08:00 UTC on 7 December";

    it("names it in a won, lost and cancelled bet's line", () => {
      expect(describeBetEvent({ ...payout("400", "400"), question })).toBe(`Bet won: 400 Yes contracts ${asks}, $400.00 received`);
      expect(describeBetEvent({ ...payout("-2", "0"), question })).toBe(`Bet lost: 2 No contracts ${asks}, nothing paid`);
      expect(describeBetEvent({ ...payout("3", "1.269"), question })).toBe(`Bet cancelled: 3 Yes contracts ${asks}, the price paid of $1.269 refunded in full`);
    });

    it("names it in a bought and a sold back bet's line, with a strike's cents and a snapshot strike's missing listing", () => {
      expect(describeBetEvent({ ...filled("buy", "5", "0.423", "-2.115", "5"), question })).toBe(`Bet bought: 5 Yes contracts ${asks} at $0.423 each, $2.115 paid`);
      const eth = { ...question, underlying_symbol: "ETH-USD", strike: "2612.5", expiry_ms: FRIDAY_8, listed: undefined };
      expect(describeBetEvent({ ...filled("sell", "3", "0.4", "1.2", "2"), question: eth })).toBe("Bet sold back: 3 Yes contracts on whether ETH will settle at or above $2,612.50 at 08:00 UTC on 11 December at $0.400 each, $1.20 received");
    });

    it("keeps the generic line when the question is null, absent, its market is no longer listed or it is malformed", () => {
      expect(describeBetEvent({ ...payout("6", "6"), question: null })).toBe("Bet won: 6 Yes contracts, $6.00 received");
      expect(describeBetEvent(filled("buy", "5", "0.423", "-2.115", "5"))).toBe("Bet bought: 5 Yes contracts at $0.423 each, $2.115 paid");
      expect(describeBetEvent({ ...payout("6", "6"), question: { ...question, underlying_symbol: null } })).toBe("Bet won: 6 Yes contracts, $6.00 received");
      expect(describeBetEvent({ ...payout("6", "6"), question: { ...question, strike: "abc" } })).toBe("Bet won: 6 Yes contracts, $6.00 received");
      expect(describeBetEvent({ ...payout("6", "6"), question: { ...question, expiry_ms: "soon" as unknown as number } })).toBe("Bet won: 6 Yes contracts, $6.00 received");
      expect(describeBetEvent({ ...payout("6", "6"), question: "x" as unknown as null })).toBe("Bet won: 6 Yes contracts, $6.00 received");
    });
  });

  it("lists the history's bets newest first, at most the number asked, and nothing else", () => {
    const history: HistoryEvent[] = [
      { ...payout("6", "6"), cursor: "9:2", ts: 9 },
      { type: "deposited", account: ME, amount: "10", cursor: "8:0", ts: 8 },
      { ...filled("buy", "6", "0.5", "-3", "6"), cursor: "7:1", ts: 7 },
      { ...filled("buy", "1", "0.5", "-0.5", "1"), cursor: "6:1", ts: 6 },
    ];
    expect(betHistoryLines(history, 2)).toEqual([
      { cursor: "9:2", ts: 9, text: "Bet won: 6 Yes contracts, $6.00 received" },
      { cursor: "7:1", ts: 7, text: "Bet bought: 6 Yes contracts at $0.500 each, $3.00 paid" },
    ]);
  });
});
