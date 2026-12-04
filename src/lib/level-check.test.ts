/** Tests for what the deal ticket and the position editor check of a take profit and stop loss before anything is signed. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, type Fixed } from "./fixed";
import { checkEditorLevels, checkTicketLevels, EMPTY_FIELDS, type EditorLevelsInput, type LevelFields, type TicketLevelsInput } from "./level-check";
import { NO_LEVELS } from "./levels";
import { btcAt, q } from "./ticket-fixtures";
import type { TicketLimits } from "./tier-view";

const market = await btcAt(100_000);
const usd = (x: Fixed) => x;
/** Room for one more working order slot, or none. */
const limits = (resting: number): TicketLimits => ({ tier: 0, bestPriceBound: null, leverage: null, weekendSets: false, orderLimit: 25, resting, levelSlots: 0 });

/** A market buy of 1 BTC with nothing held; the long would close at 99,980. */
const ticket = (patch: Partial<TicketLevelsInput>): TicketLevelsInput => ({
  market, side: "buy", qty: fixedFromInt(1), resting: false, price: q("100020"), held: 0n, heldLevels: NO_LEVELS, closing: q("99980"), capped: null, unmeasured: null, limits: limits(0), trails: false, guarantee: null, fields: EMPTY_FIELDS, toUsdDown: usd, ...patch,
});

describe("the ticket's levels on a market order", () => {
  it("checks nothing and blocks nothing with both fields empty", () => {
    expect(checkTicketLevels(ticket({}))).toMatchObject({ blocked: false, general: null, problems: { take_profit: null, stop_loss: null }, named: NO_LEVELS });
  });

  it("measures each level from the closing price of the position the order leaves, naming the nearest level accepted", () => {
    // 30 bps of 99,980 is 299.94: a take profit from 100,279.94 and a stop loss to 99,680.06.
    const check = checkTicketLevels(ticket({ fields: { takeProfit: "100200", stopLoss: "99700", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.blocked).toBe(true);
    expect(check?.problems.take_profit).toBe("Take profit too close to the closing price. In this market, a take profit on a long position must be at least 0.3% above the current closing price of 99,980.00. Set a take profit of 100,279.94 or higher.");
    expect(check?.problems.stop_loss).toBe("Stop loss too close to the closing price. In this market, a stop loss on a long position must be at least 0.3% below the current closing price of 99,980.00. Set a stop loss of 99,680.06 or lower.");
    expect(checkTicketLevels(ticket({ fields: { takeProfit: "100279.94", stopLoss: "99680.06", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ blocked: false, named: { takeProfit: q("100279.94"), stopLoss: q("99680.06"), trailBps: null, guaranteed: false } });
  });

  it("measures a take profit from the mark where the closing price may be capped nearer it, and a stop loss still from the closing price", () => {
    // A live node may cap the close nearer the mark than the console's estimate: the mark is the strictest a take profit can be measured from.
    const check = checkTicketLevels(ticket({ capped: fixedFromInt(100_000), fields: { takeProfit: "100250", stopLoss: "99700", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.problems.take_profit).toBe("Take profit too close to the market price. While the closing price is an estimate, a take profit on a long position must be at least 0.3% above the current market price of 100,000.00. Set a take profit of 100,300.00 or higher.");
    expect(check?.problems.stop_loss).toMatch(/^Stop loss too close to the closing price\. In this market, .* the current closing price of 99,980\.00\./);
    // 100,290 passes against the closing price of 99,980 but not against the mark.
    expect(checkTicketLevels(ticket({ fields: { takeProfit: "100290", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }))?.blocked).toBe(false);
    expect(checkTicketLevels(ticket({ capped: fixedFromInt(100_000), fields: { takeProfit: "100290", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }))?.blocked).toBe(true);
  });

  it("says a level on the wrong side is on the wrong side", () => {
    const check = checkTicketLevels(ticket({ side: "sell", price: q("99980"), closing: q("100020"), fields: { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.problems.stop_loss).toBe("Stop loss below the closing price. In this market, a stop loss on a short position must be above the current closing price of 100,020.00, by at least 0.3%. Set a stop loss of 100,320.06 or higher.");
  });

  it("estimates each level's result for the order's size from the price it is sent at, before the fee", () => {
    const check = checkTicketLevels(ticket({ fields: { takeProfit: "101000", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.estimates).toEqual({ take_profit: q("980"), stop_loss: q("-1020") });
  });

  it("stops levels on an order that only reduces the position, as it leaves nothing for them to protect", () => {
    const check = checkTicketLevels(ticket({ side: "sell", held: fixedFromInt(2), fields: { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check).toMatchObject({ blocked: true, general: expect.stringContaining("It only reduces your position") });
    expect(checkTicketLevels(ticket({ side: "sell", held: fixedFromInt(1), fields: { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }))?.blocked).toBe(true);
  });

  it("on an add, measures only a level it moves from the position's own, and needs no new slot", () => {
    const heldLevels = { takeProfit: q("100100"), stopLoss: q("99000"), trailBps: null, guaranteed: false };
    // The held take profit is now within the distance, but naming it unchanged does not measure it again.
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels, limits: limits(25), fields: { takeProfit: "100100", stopLoss: "99500", trail: "", stopMode: "price" as const, guaranteed: false } }))?.blocked).toBe(false);
  });

  it("on a reversal, measures every level against the new position and estimates for the part the order opens", () => {
    const check = checkTicketLevels(ticket({ held: -fixedFromInt(3), qty: fixedFromInt(4), heldLevels: { takeProfit: q("90000"), stopLoss: null, trailBps: null, guaranteed: false }, fields: { takeProfit: "100100", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.problems.take_profit).toContain("Take profit too close");
    expect(check?.estimates.take_profit).toBe(q("80"));
  });

  it("stops a first pair of levels past the tier's working order limit, but not levels the position already holds", () => {
    const fields = { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false };
    expect(checkTicketLevels(ticket({ limits: limits(25), fields }))?.general).toBe("Working order limit reached. Volume tier 0 allows up to 25 working orders at a time, and the take profit and stop loss on a position together count as one. Cancel a working order, or remove the levels from another position, to set levels here.");
    expect(checkTicketLevels(ticket({ limits: limits(24), fields }))?.general).toBeNull();
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: { takeProfit: null, stopLoss: q("98000"), trailBps: null, guaranteed: false }, limits: limits(25), fields }))?.general).toBeNull();
  });

  it("stops a new or moved level while the closing price cannot be worked out, saying why, but not a level the position already holds", () => {
    const why = "The take profit and stop loss cannot be checked at the moment. The trading terms have changed. The new terms are loading.";
    const unpriced = { closing: null, unmeasured: why };
    expect(checkTicketLevels(ticket({ ...unpriced, fields: { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ blocked: true, general: why });
    expect(checkTicketLevels(ticket({ ...unpriced, fields: EMPTY_FIELDS }))).toMatchObject({ blocked: false, general: null });
    // An add naming the stop loss the position holds measures nothing, so nothing waits for the closing price.
    const heldLevels = { takeProfit: null, stopLoss: q("99000"), trailBps: null, guaranteed: false };
    expect(checkTicketLevels(ticket({ ...unpriced, held: fixedFromInt(1), heldLevels, fields: { takeProfit: "", stopLoss: "99000", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ blocked: false, general: null });
  });

  it("says what the levels do to the position held, by what the order does to it", () => {
    const fields = { takeProfit: "", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false };
    expect(checkTicketLevels(ticket({ fields }))?.note).toBeNull();
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), fields }))?.note).toBe("This order adds to your position, so each level entered here replaces the current one, and a field left empty keeps it.");
    expect(checkTicketLevels(ticket({ held: -q("0.5"), fields }))?.note).toBe("This order reverses your position, so the position's current take profit and stop loss are removed and only the levels entered here apply to the new position.");
    expect(checkTicketLevels(ticket({ resting: true, price: fixedFromInt(95_000), held: fixedFromInt(1), fields }))?.note).toBe("When this order is executed and adds to your position, each level entered here replaces the current one, and a field left empty keeps it.");
    expect(checkTicketLevels(ticket({ resting: true, price: fixedFromInt(95_000), held: -fixedFromInt(2), fields }))?.note).toBe("If this order only reduces your position when it is executed, the levels entered here are discarded.");
  });

  it("says nothing of the order's shape while the size is empty, whatever is held", () => {
    for (const held of [0n, fixedFromInt(1), -fixedFromInt(1)]) {
      expect(checkTicketLevels(ticket({ qty: 0n, held, fields: { takeProfit: "101000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ general: null, note: null, blocked: false });
    }
  });

  it("shows no fields in a market that takes no levels", async () => {
    const old = { ...market, view: { ...market.view, min_level_distance_bps: undefined } };
    expect(checkTicketLevels(ticket({ market: old, fields: { takeProfit: "1", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }))).toBeNull();
  });
});

describe("the ticket's levels on a working order", () => {
  it("measures every level from the order's trigger price, as a long for a buy", () => {
    const check = checkTicketLevels(ticket({ resting: true, price: fixedFromInt(95_000), closing: null, fields: { takeProfit: "95100", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect(check?.problems.take_profit).toBe("Take profit too close to the trigger price. In this market, a take profit on a long position must be at least 0.3% above the order's trigger price of 95,000.00. Set a take profit of 95,285.00 or higher.");
    expect(check?.general).toBeNull();
  });

  it("estimates for the size the order would open against the position held now, none while it would only reduce it, and names a reversal", () => {
    // A sell at 95,000 names a short's take profit 1,000 below it and stop loss 1,000 above it.
    const sell = (qty: number, held: number) => checkTicketLevels(ticket({ resting: true, side: "sell", qty: fixedFromInt(qty), price: fixedFromInt(95_000), held: fixedFromInt(held), fields: { takeProfit: "94000", stopLoss: "96000", trail: "", stopMode: "price" as const, guaranteed: false } }));
    // Holding 2 long, a sell of 1 only reduces the position: the levels would be discarded, so nothing is estimated.
    expect(sell(1, 2)).toMatchObject({ blocked: false, estimates: { take_profit: null, stop_loss: null } });
    expect(sell(1, 2)?.note).toBe("If this order only reduces your position when it is executed, the levels entered here are discarded.");
    // Holding 1 long, a sell of 3 would reverse it and open 2 short.
    expect(sell(3, 1)).toMatchObject({ estimates: { take_profit: fixedFromInt(2_000), stop_loss: -fixedFromInt(2_000) }, note: "When this order is executed and reverses your position, the position's current take profit and stop loss are removed and only the levels entered here apply to the new position." });
    // With nothing held, or held short, the order opens or adds its whole size.
    expect(sell(3, 0)).toMatchObject({ estimates: { take_profit: fixedFromInt(3_000), stop_loss: -fixedFromInt(3_000) }, note: null });
    expect(sell(3, -1)?.estimates.take_profit).toBe(fixedFromInt(3_000));
    expect(sell(3, -1)?.note).toBe("When this order is executed and adds to your position, each level entered here replaces the current one, and a field left empty keeps it.");
  });
});

describe("the position editor's levels", () => {
  const editor = (patch: Partial<EditorLevelsInput>): EditorLevelsInput => ({
    market, qty: fixedFromInt(1), entry: fixedFromInt(99_000), held: { takeProfit: q("101000"), stopLoss: q("98000"), trailBps: null, guaranteed: false }, closing: q("99980"), noClosing: "No closing price.", shut: false, capped: null, limits: limits(25), trails: false, guarantee: null, fields: { takeProfit: "101000", stopLoss: "98000", trail: "", stopMode: "price" as const, guaranteed: false }, toUsdDown: usd, ...patch,
  });

  it("offers no save until the fields change the position's levels", () => {
    expect(checkEditorLevels(editor({}))).toMatchObject({ changed: false, blocked: false });
    expect(checkEditorLevels(editor({ fields: { takeProfit: "101000", stopLoss: "98500", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ changed: true, blocked: false });
  });

  it("removes a level whose field is emptied, and both with both emptied, checking nothing", () => {
    expect(checkEditorLevels(editor({ fields: EMPTY_FIELDS, closing: null }))).toMatchObject({ changed: true, blocked: false, named: NO_LEVELS });
  });

  it("measures only a moved level from the position's closing price", () => {
    const check = checkEditorLevels(editor({ held: { takeProfit: q("100100"), stopLoss: q("98000"), trailBps: null, guaranteed: false }, fields: { takeProfit: "100100", stopLoss: "99900", trail: "", stopMode: "price" as const, guaranteed: false } }));
    expect([check.problems.take_profit, check.problems.stop_loss?.slice(0, 33)]).toEqual([null, "Stop loss too close to the closin"]);
  });

  it("says why a moved level cannot be checked while the position has no closing price", () => {
    expect(checkEditorLevels(editor({ closing: null, fields: { takeProfit: "102000", stopLoss: "98000", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ blocked: true, general: "No closing price." });
  });

  it("stops a first pair on a position with none past the working order limit", () => {
    expect(checkEditorLevels(editor({ held: NO_LEVELS, fields: { takeProfit: "102000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } })).general).toContain("Working order limit reached.");
    expect(checkEditorLevels(editor({ held: NO_LEVELS, limits: limits(24), fields: { takeProfit: "102000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false } })).blocked).toBe(false);
  });

  it("estimates each level's result for the whole position from its entry", () => {
    expect(checkEditorLevels(editor({})).estimates).toEqual({ take_profit: fixedFromInt(2_000), stop_loss: fixedFromInt(-1_000) });
  });

  it("refuses a field it cannot read, and does not count it as a change", () => {
    expect(checkEditorLevels(editor({ fields: { takeProfit: "1o1000", stopLoss: "98000", trail: "", stopMode: "price" as const, guaranteed: false } }))).toMatchObject({ changed: false, blocked: true, problems: { take_profit: "Enter the take profit in digits, such as 61250.50." } });
  });
});

/** The fields with the stop chosen as a trailing distance, in percent. */
const trailing = (trail: string, takeProfit = ""): LevelFields => ({ takeProfit, stopLoss: "", trail, stopMode: "trail", guaranteed: false });

describe("the ticket's trailing stop", () => {
  it("names a distance in basis points in place of a stop loss, ignoring the price typed for the other choice", () => {
    const check = checkTicketLevels(ticket({ trails: true, fields: { ...trailing("0.5"), stopLoss: "99000" } }));
    expect(check).toMatchObject({ blocked: false, named: { takeProfit: null, stopLoss: null, trailBps: 50, guaranteed: false }, problems: { stop_loss: null } });
  });

  it("says where the stop would start from the market price, and names no stop loss estimate", () => {
    const check = checkTicketLevels(ticket({ trails: true, fields: trailing("0.5") }));
    expect(check?.trailNote).toBe("The trailing stop would start at 99,500.00.");
    expect(check?.estimates.stop_loss).toBeNull();
  });

  it("ignores a trailing stop where the server takes none", () => {
    expect(checkTicketLevels(ticket({ trails: false, fields: trailing("0.5", "101000") }))).toMatchObject({ named: { takeProfit: q("101000"), trailBps: null, guaranteed: false }, trailNote: null });
  });

  it("stops a distance outside the market's limits, naming them, before anything else", () => {
    const limitsText = "Trailing distance outside the limits. In this market, a trailing stop must be at least 0.3% and at most 50%. Enter a distance within those limits.";
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("0.29") }))).toMatchObject({ blocked: true, problems: { stop_loss: limitsText } });
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("50.01") }))?.problems.stop_loss).toBe(limitsText);
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("50") }))?.blocked).toBe(false);
  });

  it("stops a distance whose first stop lies closer to the closing price than the minimum distance, naming the smallest accepted", () => {
    // The long closes at 99,980, so a stop must start at 99,680.06 or lower: 0.3% of 100,000 starts at 99,700.
    const check = checkTicketLevels(ticket({ trails: true, fields: trailing("0.3") }));
    expect(check).toMatchObject({ blocked: true, trailNote: null });
    expect(check?.problems.stop_loss).toBe("Trailing distance too small. A trailing stop of 0.3% would start at 99,700.00, but in this market a stop on a long position must be at least 0.3% below the current closing price of 99,980.00. Set a distance of 0.32% or more.");
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("0.32") }))?.blocked).toBe(false);
  });

  it("measures a short's first stop above the market price", () => {
    const check = checkTicketLevels(ticket({ side: "sell", price: q("99980"), closing: q("100020"), trails: true, fields: trailing("0.3") }));
    expect(check?.problems.stop_loss).toBe("Trailing distance too small. A trailing stop of 0.3% would start at 100,300.00, but in this market a stop on a short position must be at least 0.3% above the current closing price of 100,020.00. Set a distance of 0.33% or more.");
  });

  it("reads a distance it cannot, saying so", () => {
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("1,5") }))).toMatchObject({ blocked: true, problems: { stop_loss: "Enter the trailing distance as a percentage in digits, such as 1.5." }, named: { trailBps: null, guaranteed: false } });
    expect(checkTicketLevels(ticket({ trails: true, fields: trailing("0.255") }))?.problems.stop_loss).toBe("Enter the trailing distance with at most two decimal places, such as 1.25.");
  });

  it("checks only the limits for a working order, whose stop starts from the market price at its execution", () => {
    const check = checkTicketLevels(ticket({ resting: true, price: q("99000"), trails: true, fields: trailing("0.3") }));
    expect(check).toMatchObject({ blocked: false, trailNote: "The trailing stop is set from the market price when this order is executed." });
    expect(checkTicketLevels(ticket({ resting: true, price: q("99000"), trails: true, fields: trailing("0.2") }))?.problems.stop_loss).toContain("Trailing distance outside the limits.");
  });

  it("stops a trailing stop on an order that only reduces the position, as it does a stop loss", () => {
    const check = checkTicketLevels(ticket({ side: "sell", held: fixedFromInt(2), trails: true, fields: trailing("1") }));
    expect(check).toMatchObject({ blocked: true, general: expect.stringContaining("It only reduces your position") });
  });

  it("checks the limits of every trail an order names, as the engine does, though an add names the distance held", () => {
    const stricter = { ...market, view: { ...market.view, min_level_distance_bps: 60 } };
    const held = { takeProfit: null, stopLoss: null, trailBps: 40, guaranteed: false };
    expect(checkTicketLevels(ticket({ market: stricter, held: fixedFromInt(1), heldLevels: held, trails: true, fields: trailing("0.4") }))?.problems.stop_loss).toContain("Trailing distance outside the limits.");
  });

  it("does not measure a distance an add leaves as the position holds it, and measures one it changes", () => {
    const held = { takeProfit: null, stopLoss: null, trailBps: 30, guaranteed: false };
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, trails: true, fields: trailing("0.3") }))).toMatchObject({ blocked: false, trailNote: null });
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, trails: true, fields: trailing("0.31") }))?.blocked).toBe(true);
  });

  it("counts a trailing stop, with the take profit, as the position's one working order", () => {
    expect(checkTicketLevels(ticket({ limits: limits(25), trails: true, fields: trailing("1") }))?.general).toContain("Working order limit reached.");
    expect(checkTicketLevels(ticket({ limits: limits(24), trails: true, fields: trailing("1") }))?.general).toBeNull();
  });
});

describe("the position editor's trailing stop", () => {
  const editor = (patch: Partial<EditorLevelsInput>): EditorLevelsInput => ({
    market, qty: fixedFromInt(1), entry: fixedFromInt(99_000), held: NO_LEVELS, closing: q("99980"), noClosing: "No closing price.", shut: false, capped: null, limits: limits(0), trails: true, guarantee: null, fields: EMPTY_FIELDS, toUsdDown: usd, ...patch,
  });

  it("offers a save for a trailing stop set anew, measured from the market price", () => {
    expect(checkEditorLevels(editor({ fields: trailing("1") }))).toMatchObject({ changed: true, blocked: false, named: { trailBps: 100, guaranteed: false }, trailNote: "The trailing stop would start at 99,000.00." });
    expect(checkEditorLevels(editor({ fields: trailing("0.3") })).problems.stop_loss).toContain("Trailing distance too small.");
  });

  it("offers no save, and measures nothing, for the distance the position holds", () => {
    // The market has since come within the minimum distance of the stop's first level: a held distance is not measured again.
    const check = checkEditorLevels(editor({ held: { takeProfit: null, stopLoss: null, trailBps: 30, guaranteed: false }, fields: trailing("0.3") }));
    expect(check).toMatchObject({ changed: false, blocked: false, trailNote: null });
  });

  it("offers a save for replacing a stop loss with a trailing stop and a trailing stop with a stop loss", () => {
    const stop = { takeProfit: null, stopLoss: q("98000"), trailBps: null, guaranteed: false };
    expect(checkEditorLevels(editor({ held: stop, fields: trailing("1") }))).toMatchObject({ changed: true, named: { stopLoss: null, trailBps: 100, guaranteed: false } });
    const trail = { takeProfit: null, stopLoss: null, trailBps: 100, guaranteed: false };
    expect(checkEditorLevels(editor({ held: trail, fields: { takeProfit: "", stopLoss: "98000", trail: "1", stopMode: "price", guaranteed: false } }))).toMatchObject({ changed: true, named: { stopLoss: q("98000"), trailBps: null, guaranteed: false } });
  });

  it("leaves a held distance be when the market's minimum has since risen past it, and checks a new one against the new minimum", () => {
    const stricter = { ...market, view: { ...market.view, min_level_distance_bps: 60 } };
    const held = { takeProfit: null, stopLoss: null, trailBps: 40, guaranteed: false };
    expect(checkEditorLevels(editor({ market: stricter, held, fields: trailing("0.4") }))).toMatchObject({ changed: false, blocked: false });
    expect(checkEditorLevels(editor({ market: stricter, held, fields: trailing("0.4", "101000") }))).toMatchObject({ changed: true, blocked: false });
    expect(checkEditorLevels(editor({ market: stricter, held, fields: trailing("0.5") })).problems.stop_loss).toContain("at least 0.6%");
  });

  it("removes a trailing stop whose field is emptied", () => {
    expect(checkEditorLevels(editor({ held: { takeProfit: null, stopLoss: null, trailBps: 100, guaranteed: false }, fields: trailing("") }))).toMatchObject({ changed: true, blocked: false, named: NO_LEVELS });
  });

  it("refuses a distance it cannot read, and does not count it as a change", () => {
    expect(checkEditorLevels(editor({ fields: trailing("abc") }))).toMatchObject({ changed: false, blocked: true });
  });

  it("says why a new distance cannot be checked while the position has no closing price", () => {
    expect(checkEditorLevels(editor({ closing: null, fields: trailing("1") }))).toMatchObject({ blocked: true, general: "No closing price." });
  });
});

describe("the position editor at the working-order limit", () => {
  const full: TicketLimits = { tier: 0, bestPriceBound: null, leverage: null, weekendSets: false, orderLimit: 25, resting: 25, levelSlots: 0 };
  const edit = (patch: Partial<EditorLevelsInput>): EditorLevelsInput => ({
    market, qty: fixedFromInt(1), entry: fixedFromInt(99_000), held: NO_LEVELS, closing: q("99980"), noClosing: "No closing price.", shut: false, capped: null, limits: full, trails: false, guarantee: null,
    fields: { takeProfit: "102000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false }, toUsdDown: usd, ...patch,
  });

  it("refuses a first level for a position that holds none, and not for one that holds a level the editor does not offer", () => {
    expect(checkEditorLevels(edit({}))?.general).toMatch(/Working order limit reached/);
    // A knock-out's own level already takes its position's slot.
    expect(checkEditorLevels(edit({ slotHeld: true }))?.general).toBeNull();
  });
});
