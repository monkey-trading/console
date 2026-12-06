/** Tests for the bets model: the board and holdings decoded from the server's reads, the order a bet is, a sale back's quoted price, the ticket's checks, and a settlement of a held question. */

import { describe, expect, it } from "vitest";

import type { BinariesView, BinaryHoldingWire } from "./engine/binary-types";
import { betOrder, checkBet, decodeBoard, decodeHoldings, heldQty, newestFirst, sellBackOrder, settlesHeld, strikeOf, underlyingOf, worstPrice, type BetHolding } from "./bets";
import { fixedFromInt, parseFixed } from "./fixed";

const f = (text: string) => parseFixed(text) ?? 0n;
const price = (bid: string, ask: string, mid: string) => ({ bid, ask, mid });

const VIEW: BinariesView = {
  now_ms: 1_000, price_tick_bps: 10, min_set_interval_ms: 5_000,
  underlyings: [{
    market: 1, symbol: "BTC-USD", named: true,
    expiries: [
      { kind: "weekly", expiry_ms: 9_000, cutoff_ms: 8_000, settlement_window_start_ms: 7_000, settlement_window_ms: 2_000, strikes: [] },
      {
        kind: "daily", expiry_ms: 9_000, cutoff_ms: 8_000, settlement_window_start_ms: 7_000, settlement_window_ms: 2_000,
        strikes: [
          { market: 11, symbol: "BTC-USD-20261029-D-99000", strike: "99000", yes: price("0.6", "0.636", "0.618"), no: price("0.364", "0.4", "0.382"), tradable: true, capacity: { yes: "500", no: "0" } },
          { market: 12, symbol: "BTC-USD-20261029-D-101000", strike: "101000", tradable: false, reason: "no_index" },
        ],
      },
      { kind: "daily", expiry_ms: 5_000, cutoff_ms: 4_000, settlement_window_start_ms: 3_000, settlement_window_ms: 2_000, strikes: [] },
    ],
  }],
};

describe("decodeBoard", () => {
  it("orders the expiries by time, a daily before a weekly at the same time, and each expiry's questions from the highest strike", () => {
    const board = decodeBoard(VIEW);
    expect(board.underlyings[0]?.expiries.map((e) => [e.kind, e.expiryMs])).toEqual([["daily", 5_000], ["daily", 9_000], ["weekly", 9_000]]);
    expect(board.underlyings[0]?.expiries[1]?.strikes).toEqual([
      { market: 12, strike: fixedFromInt(101_000), yes: null, no: null, tradable: false, reason: "no_index", capacity: null },
      { market: 11, strike: fixedFromInt(99_000), yes: { bid: f("0.6"), ask: f("0.636") }, no: { bid: f("0.364"), ask: f("0.4") }, tradable: true, reason: null, capacity: { yes: fixedFromInt(500), no: 0n } },
    ]);
  });

  it("refuses a malformed price, which the server never signs", () => {
    const bad = structuredClone(VIEW);
    const strike = bad.underlyings[0]?.expiries[1]?.strikes[0];
    if (strike?.yes === undefined) throw new Error("fixture");
    strike.yes.ask = "0.6.3";
    expect(() => decodeBoard(bad)).toThrow("engine sent a malformed decimal: 0.6.3");
  });
});

describe("strikeOf", () => {
  it("finds a question in any expiry, and none for a market not listed", () => {
    const board = decodeBoard(VIEW);
    expect(strikeOf(board, 11)?.strike).toBe(fixedFromInt(99_000));
    expect(strikeOf(board, 13)).toBeUndefined();
  });
});

describe("decodeHoldings", () => {
  const held = (over: Partial<BinaryHoldingWire> = {}): BinaryHoldingWire => ({ symbol: "ETH-USD-20261030-W-2625", strike: "2625", expiry_ms: 9_000, side: "no", contracts: "4", paid_per_contract: "0.41", sell_back: "1.5", payout_if_wins: "4", ...over });

  it("reads each holding in the trader's terms, the soonest expiry first and then the highest strike", () => {
    expect(decodeHoldings({ "21": held(), "22": held({ symbol: "BTC-USD-20261029-D-99000", strike: "99000", expiry_ms: 5_000, side: "yes" }), "23": held({ strike: "2725", sell_back: undefined }) })).toEqual([
      { market: 22, underlying: "BTC-USD", strike: fixedFromInt(99_000), expiryMs: 5_000, side: "yes", contracts: fixedFromInt(4), paidPerContract: f("0.41"), sellBack: f("1.5"), payoutIfWins: fixedFromInt(4) },
      { market: 23, underlying: "ETH-USD", strike: fixedFromInt(2_725), expiryMs: 9_000, side: "no", contracts: fixedFromInt(4), paidPerContract: f("0.41"), sellBack: null, payoutIfWins: fixedFromInt(4) },
      { market: 21, underlying: "ETH-USD", strike: fixedFromInt(2_625), expiryMs: 9_000, side: "no", contracts: fixedFromInt(4), paidPerContract: f("0.41"), sellBack: f("1.5"), payoutIfWins: fixedFromInt(4) },
    ]);
  });

  it("is undefined while the account holds none, and leaves a malformed holding out", () => {
    expect(decodeHoldings(undefined)).toBeUndefined();
    expect(decodeHoldings({ "21": held({ contracts: "four" }), "22": held({ sell_back: "x" }) })).toEqual([]);
  });
});

describe("underlyingOf", () => {
  it("is the symbol before its date, tag and strike", () => {
    expect(underlyingOf("BTC-USD-20261029-D-99000")).toBe("BTC-USD");
    expect(underlyingOf("ETH-USD-20261030-W-2612.5")).toBe("ETH-USD");
    expect(underlyingOf("ODD")).toBe("ODD");
  });
});

describe("betOrder", () => {
  const yes = { bid: f("0.6"), ask: f("0.636") };
  it("buys yes with a buy at the yes ask and no with a sell at the yes bid, each carrying its bound", () => {
    expect(betOrder("yes", "buy", yes, 25)).toEqual({ side: "buy", quoted: f("0.636"), maxSlippageBps: 25 });
    expect(betOrder("no", "buy", yes, 25)).toEqual({ side: "sell", quoted: f("0.6"), maxSlippageBps: 25 });
  });

  it("sells yes back with a sell at the yes bid and no back with a buy at the yes ask", () => {
    expect(betOrder("yes", "sell", yes, 5)).toEqual({ side: "sell", quoted: f("0.6"), maxSlippageBps: 5 });
    expect(betOrder("no", "sell", yes, 5)).toEqual({ side: "buy", quoted: f("0.636"), maxSlippageBps: 5 });
  });
});

describe("sellBackOrder", () => {
  const holding = (side: "yes" | "no", sellBack: string | null): BetHolding => ({ market: 11, underlying: "BTC-USD", strike: fixedFromInt(99_000), expiryMs: 9_000, side, contracts: fixedFromInt(5), paidPerContract: f("0.5"), sellBack: sellBack === null ? null : f(sellBack), payoutIfWins: fixedFromInt(5) });

  it("quotes the yes price behind the row's figure: the bid for yes, and one less the no price for no", () => {
    expect(sellBackOrder(holding("yes", "3"), 25)).toEqual({ side: "sell", quoted: f("0.6"), maxSlippageBps: 25 });
    expect(sellBackOrder(holding("no", "1.82"), 25)).toEqual({ side: "buy", quoted: f("0.636"), maxSlippageBps: 25 });
  });

  it("is none while the question has no price", () => {
    expect(sellBackOrder(holding("yes", null), 25)).toBeNull();
  });
});

describe("worstPrice", () => {
  it("is the price moved against the order by its whole bound, in bps of the 1 a contract pays, and never more than 1", () => {
    expect(worstPrice(f("0.636"), 25)).toBe(f("0.6385"));
    expect(worstPrice(f("0.4"), 0)).toBe(f("0.4"));
    expect(worstPrice(f("0.999"), 25)).toBe(fixedFromInt(1));
  });
});

describe("checkBet", () => {
  it("takes whole contracts of at least one, at their cost at the price shown and at the most the bound lets them cost", () => {
    expect(checkBet(" 12 ", f("0.25"), null, null, 25)).toEqual({ ok: true, contracts: fixedFromInt(12), cost: fixedFromInt(3), maxCost: f("3.03") });
  });

  it("refuses a part contract, none, text and more than the server takes", () => {
    for (const text of ["1.5", "0", "", "ten", "-2", "1000000001"]) expect(checkBet(text, f("0.25"), null, null, 25)).toEqual({ ok: false, problem: { kind: "contracts" } });
  });

  it("refuses more contracts than the side still takes, and more cost than the cash available, the capacity first", () => {
    expect(checkBet("11", f("0.5"), fixedFromInt(10), fixedFromInt(5), 25)).toEqual({ ok: false, problem: { kind: "capacity", max: fixedFromInt(10) } });
    expect(checkBet("10", f("0.5"), fixedFromInt(10), fixedFromInt(5), 25)).toEqual({ ok: true, contracts: fixedFromInt(10), cost: fixedFromInt(5), maxCost: f("5.025") });
    expect(checkBet("10", f("0.5"), fixedFromInt(10), f("4.99"), 25)).toEqual({ ok: false, problem: { kind: "cash", cost: fixedFromInt(5), available: f("4.99") } });
  });
});

describe("settlesHeld", () => {
  const settled = (market: number) => ({ type: "binary_settled" as const, market, strike: "99000", expiry_ms: 9_000, average: "100000", yes: true, void: false, holders: 1, paid: "1", payouts_root: "0x00" });

  it("is true for a settlement of a question the account has held, and false for another's or with none held", () => {
    expect(settlesHeld([settled(11)], new Set([11, 14]))).toBe(true);
    expect(settlesHeld([settled(12)], new Set([11, 14]))).toBe(false);
    expect(settlesHeld([settled(11)], new Set())).toBe(false);
  });
});

describe("heldQty", () => {
  const holdings = decodeHoldings({
    "11": { symbol: "BTC-USD-20261029-D-99000", strike: "99000", expiry_ms: 9_000, side: "yes", contracts: "3", paid_per_contract: "0.5", payout_if_wins: "3" },
    "12": { symbol: "BTC-USD-20261029-D-98000", strike: "98000", expiry_ms: 9_000, side: "no", contracts: "2", paid_per_contract: "0.4", payout_if_wins: "2" },
  });

  it("signs a holding as the engine does, yes positive and no negative, and is zero with none", () => {
    expect([heldQty(holdings, 11), heldQty(holdings, 12), heldQty(holdings, 13), heldQty(undefined, 11)]).toEqual([fixedFromInt(3), fixedFromInt(-2), 0n, 0n]);
  });
});

describe("newestFirst", () => {
  it("orders a later command first, and a later event of one command first, comparing whole numbers", () => {
    const events = ["9:2", "10:0", "9:10", "100:1"].map((cursor) => ({ cursor }));
    expect(newestFirst(events).map((e) => e.cursor)).toEqual(["100:1", "10:0", "9:10", "9:2"]);
  });

  it("refuses a cursor that is not seq:index", () => {
    expect(() => newestFirst([{ cursor: "9:2" }, { cursor: "nine" }])).toThrow("a history cursor is not seq:index: nine");
  });
});
