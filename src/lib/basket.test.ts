import { describe, expect, it } from "vitest";

import { BASKET_PROTOCOL, checkBasket, emptyRow, offeredBasket, previewKeyOf, previewOf, type BasketRow } from "./basket";
import { closeProblem, historyRows, LARGER_NOW } from "./basket-history";
import { describeBasketRefusal, describeFilled, describeLegs, describePreviewRefusal } from "./basket-words";
import type { EngineEvent } from "./engine/types";

const row = (key: number, market: number | null, side: "buy" | "sell", size: string): BasketRow => ({ key, market, side, size });
const symbolOf = (id: number) => ({ 1: "BTC-USD", 2: "ETH-USD", 3: "XAU-USD" })[id] ?? `market ${id}`;
const ME = "0xabc0000000000000000000000000000000000001";
const fill = (order_id: number, market: number, side: "buy" | "sell", qty: string): EngineEvent => ({ type: "fill", account: ME, order_id, market, side, qty, price: "1", index: "1", spread_bps: 0, realised_pnl: "0", profit_fee: "0", position: qty, liquidation: false });

describe("offering the basket", () => {
  it("is from V101", () => {
    expect([offeredBasket(null), offeredBasket(BASKET_PROTOCOL - 1), offeredBasket(BASKET_PROTOCOL), offeredBasket(102)]).toEqual([false, false, true, true]);
  });
});

describe("checking the rows", () => {
  it("takes two markets with sizes as an order, in row order", () => {
    const check = checkBasket([row(1, 1, "buy", "0.5"), row(2, 2, "sell", "10")]);
    expect(check.ok && check.legs.map((l) => [l.market, l.side, l.qty])).toEqual([[1, "buy", 500_000_000n], [2, "sell", 10_000_000_000n]]);
  });

  it.each([
    ["one row", [row(1, 1, "buy", "1")], "Add at least two markets."],
    ["no market", [row(1, 1, "buy", "1"), row(2, null, "sell", "1")], "Choose a market for every row."],
    ["no size", [row(1, 1, "buy", "1"), row(2, 2, "sell", "")], "Enter a size for every row."],
    ["a zero size", [row(1, 1, "buy", "1"), row(2, 2, "sell", "0")], "Enter a size for every row."],
    ["a market twice", [row(1, 1, "buy", "1"), row(2, 1, "sell", "1")], "Each market can appear only once."],
  ])("refuses %s", (_, rows, problem) => {
    expect(checkBasket(rows)).toEqual({ ok: false, problem });
  });

  it("refuses more than ten rows", () => {
    expect(checkBasket(Array.from({ length: 11 }, (_, n) => row(n, n + 1, "buy", "1")))).toEqual({ ok: false, problem: "A basket has at most 10 markets." });
  });

  it("refuses a size that is not digits", () => {
    const check = checkBasket([row(1, 1, "buy", "1"), row(2, 2, "sell", "abc")]);
    expect(check.ok).toBe(false);
  });

  it("starts with a buy and a sell, and names the same preview for the same legs", () => {
    expect([emptyRow(1).side, emptyRow(2, "sell").side]).toEqual(["buy", "sell"]);
    const check = checkBasket([row(1, 1, "buy", "0.5"), row(2, 2, "sell", "10")]);
    if (!check.ok) throw new Error("ok");
    expect(previewKeyOf(previewOf(ME, check.legs))).toBe(previewKeyOf(previewOf(ME, check.legs)));
    expect(previewKeyOf(previewOf(ME, check.legs))).not.toBe(previewKeyOf(previewOf(ME, check.legs, true)));
  });
});

describe("what the basket says", () => {
  it("lists the legs in a sentence", () => {
    expect(describeLegs([{ market: 1, side: "buy", qty: "0.5" }, { market: 2, side: "sell", qty: "10" }], symbolOf, true)).toBe("bought 0.5 BTC-USD and sold 10 ETH-USD");
    expect(describeLegs([{ market: 1, side: "buy", qty: "1" }, { market: 2, side: "sell", qty: "2" }, { market: 3, side: "buy", qty: "3" }], symbolOf)).toBe("buy 1 BTC-USD, sell 2 ETH-USD and buy 3 XAU-USD");
  });

  it("names the leg a refusal concerns, and says nothing traded", () => {
    const text = describeBasketRefusal({ leg: 1, reason: { kind: "market_closed" } }, [{ market: 1 }, { market: 2 }], symbolOf);
    expect(text).toBe("The second leg, in ETH-USD, was not accepted. This market is closed. Nothing was traded.");
  });

  it("names no leg when the order as a whole is refused, and speaks of a preview in the conditional", () => {
    expect(describeBasketRefusal({ leg: null, reason: { kind: "insufficient_margin", equity: "100", required: "250" } }, [{ market: 1 }], symbolOf, true)).toMatch(/^The order would be refused\. Insufficient margin/);
  });

  it("describes a preview's refusal, and none for a preview that would run", () => {
    const base = { seq: 1, account: ME, reduce_only: false, legs: [], equity: "1", initial_margin: "1", maintenance_margin: "1" };
    expect(describePreviewRefusal({ ...base, refused: null }, [], symbolOf)).toBeNull();
    expect(describePreviewRefusal({ ...base, refused: { leg: 0, reason: { kind: "reduce_only" } } }, [{ market: 3 }], symbolOf)).toMatch(/^The first leg, in XAU-USD, would be refused\./);
  });

  it("describes the fills of a basket that filled, from the events that answered it", () => {
    const events: EngineEvent[] = [{ type: "multi_order_accepted", account: ME, group: 9, legs: [[0, 5], [1, 6]] }, fill(5, 1, "buy", "0.5"), fill(6, 2, "sell", "10")];
    expect(describeFilled(events, symbolOf)).toBe("Your order filled: you bought 0.5 BTC-USD and sold 10 ETH-USD.");
    expect(describeFilled([fill(5, 1, "buy", "0.5")], symbolOf)).toBeNull();
  });
});

describe("the history", () => {
  const cursor = (event: EngineEvent, n: number) => ({ ...event, cursor: String(n), ts: n });
  it("folds a basket's fills into one line, and offers the legs that would close it", () => {
    // Newest first, as the history lists them: the later fill comes before the earlier one and before the acceptance.
    const history = [cursor(fill(7, 3, "buy", "1"), 4), cursor(fill(6, 2, "sell", "10"), 3), cursor(fill(5, 1, "buy", "0.5"), 2), cursor({ type: "multi_order_accepted", account: ME, group: 9, legs: [[0, 5], [1, 6]] }, 1)];
    const rows = historyRows(history, symbolOf);
    expect(rows.map((r) => r.text)).toEqual([expect.stringContaining("XAU-USD"), expect.stringMatching(/^Multi-leg order filled: you bought 0\.5 BTC-USD and sold 10 ETH-USD\.$/)]);
    expect(rows[1]?.closes).toEqual([{ market: 1, side: "sell", qty: "0.5" }, { market: 2, side: "buy", qty: "10" }]);
    expect(rows[0]?.closes).toBeNull();
  });

  it("says a refused basket in one line naming its leg number", () => {
    const rows = historyRows([cursor({ type: "multi_order_rejected", account: ME, leg: 1, reason: { kind: "market_closed" } }, 1)], symbolOf);
    expect(rows[0]?.text).toBe("Multi-leg order rejected: leg 2 was refused. This market is closed.");
  });
});

describe("closing a basket after a share split", () => {
  const closes = [{ market: 1, side: "sell" as const, qty: "0.5" }, { market: 2, side: "buy" as const, qty: "10" }];
  const held = (btc: bigint, eth: bigint) => new Map([[1, btc], [2, eth]]);

  it("is offered while no position the order made is larger now than the order made it", () => {
    expect(closeProblem(closes, held(500_000_000n, -10_000_000_000n))).toBeNull();
    expect(closeProblem(closes, held(200_000_000n, -4_000_000_000n))).toBeNull();
    expect(closeProblem(closes, held(0n, 0n))).toBeNull();
  });

  it("is withheld, with the reason, when a split has made a position larger, whether or not it left cash behind (a 4:1 split of this order's 0.5 makes 2)", () => {
    expect(closeProblem(closes, held(2_000_000_000n, -10_000_000_000n))).toBe(LARGER_NOW);
    expect(closeProblem(closes, held(500_000_000n, -40_000_000_000n))).toBe(LARGER_NOW);
  });

  it("leaves alone a position on the other side, which a reduce-only leg refuses on its own", () => {
    expect(closeProblem(closes, held(-9_000_000_000n, 5_000_000_000n))).toBeNull();
  });
});
