/** Tests for the account notice a stream message raises: a close-out, a level that closed a position, or orders the node cancelled. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, StreamMessage } from "../engine/types";
import { accountNotice } from "./account-notice";

const ME = "0xAbC0000000000000000000000000000000000001";
const OTHER = "0x0000000000000000000000000000000000000002";
const message = (events: EngineEvent[]): StreamMessage => ({ offset: "9:0", type: "command", seq: 9, ts: 0, cmd: { type: "tick" }, events });
const symbolOf = (id: number) => (id === 1 ? "BTC-USD" : "ETH-USD");
const say = (events: EngineEvent[]) => accountNotice(message(events), ME, null, symbolOf)?.text ?? null;
const tone = (events: EngineEvent[]) => accountNotice(message(events), ME, null, symbolOf)?.tone;

const triggered = (account: string, market: number, level: "take_profit" | "stop_loss", order_id: number): EngineEvent => ({ type: "position_level_triggered", account, market, level, price: level === "take_profit" ? "105000" : "95000", order_id });
const fill = (account: string, order_id: number, price: string): EngineEvent => ({ type: "fill", account, order_id, market: 1, side: "sell", qty: "1", price, index: price, spread_bps: 0, realised_pnl: "0", profit_fee: "0", position: "0", liquidation: false });

describe("accountNotice", () => {
  it("names the level that closed the viewer's position and the price of the fill that closed it", () => {
    expect(say([triggered(ME.toLowerCase(), 1, "stop_loss", 7), fill(ME.toLowerCase(), 7, "94980.5")])).toBe("Your stop loss at 95,000 on BTC-USD was reached, so the entire position was closed at 94,980.5. The details are shown in History.");
  });

  it("names every level that fired in one message, and none of another account's", () => {
    const events = [triggered(ME, 1, "take_profit", 7), fill(ME, 7, "105010"), triggered(OTHER, 1, "stop_loss", 8), triggered(ME, 2, "stop_loss", 9)];
    expect(say(events)).toBe("Your take profit at 105,000 on BTC-USD was reached, so the entire position was closed at 105,010. Your stop loss at 95,000 on ETH-USD was reached, so the entire position was closed. The details are shown in History.");
    expect(say([triggered(OTHER, 1, "stop_loss", 8)])).toBeNull();
  });

  it("puts a close-out first, then a level, then orders the node cancelled", () => {
    const closeOut: EngineEvent = { type: "close_out", account: ME, equity: "1", margin: "10" };
    const cancelled: EngineEvent = { type: "order_cancelled", account: ME, order_id: 4, reason: "unfillable" };
    expect(say([triggered(ME, 1, "stop_loss", 7), closeOut])).toMatch(/^Your positions were closed out/);
    expect(say([cancelled, triggered(ME, 1, "stop_loss", 7)])).toMatch(/^Your stop loss at 95,000/);
    expect(say([cancelled])).toBe("Order 4 could not be filled, so it has been cancelled.");
  });

  it("tells a level's close as a status, and a close-out or a cancelled order as a failure", () => {
    expect([tone([triggered(ME, 1, "stop_loss", 7)]), tone([{ type: "close_out", account: ME, equity: "1", margin: "10" }]), tone([{ type: "order_cancelled", account: ME, order_id: 4, reason: "unfillable" }])]).toEqual(["info", "error", "error"]);
  });

  it("names a trailing stop that closed the position by its distance, from the removal in the same message, and not another market's", () => {
    const removed = (market: number, reason: "stop_loss" | "take_profit" = "stop_loss"): EngineEvent => ({ type: "position_levels_removed", account: ME, market, trail_bps: 100, reason });
    expect(say([triggered(ME, 1, "stop_loss", 7), fill(ME, 7, "94980.5"), removed(1)])).toBe("Your trailing stop of 1% at 95,000 on BTC-USD was reached, so the entire position was closed at 94,980.5. The details are shown in History.");
    expect(say([triggered(ME, 1, "stop_loss", 7), removed(2)])).toMatch(/^Your stop loss at 95,000 on BTC-USD/);
    // A trail discarded earlier in the message does not name the stop that closed the position.
    expect(say([{ ...removed(1, "stop_loss"), reason: "not_opened" } as EngineEvent, triggered(ME, 1, "stop_loss", 7)])).toMatch(/^Your stop loss at 95,000/);
    // A take profit is never named a trailing stop.
    expect(say([triggered(ME, 1, "take_profit", 7), removed(1, "take_profit")])).toMatch(/^Your take profit at/);
  });

  it("says a guaranteed stop closed the position at its level and what the premium was, from the fill in the same message", () => {
    const filled = (order: number): EngineEvent => ({ type: "guaranteed_stop_filled", account: ME, market: 1, level: "95000", closing_price: "89982", shortfall: "5018", premium: "47.5", order_id: order });
    expect(say([triggered(ME, 1, "stop_loss", 7), filled(7), fill(ME, 7, "95000")])).toBe("Your guaranteed stop loss at 95,000 on BTC-USD was reached, so the entire position was closed at that level, where an ordinary stop loss would have closed it at 89,982, and a premium of $47.50 was charged. The details are shown in History.");
    // A fill for another order does not name this stop.
    expect(say([triggered(ME, 1, "stop_loss", 7), filled(8)])).toMatch(/^Your stop loss at 95,000/);
  });

  it("pairs each stop that closed a position with the removal its own closing fill produced, in either order of a trailing and a fixed stop", () => {
    const stopped = (trail: boolean, order: number): EngineEvent[] => [
      triggered(ME, 1, "stop_loss", order), fill(ME, order, "94000"),
      trail ? { type: "position_levels_removed", account: ME, market: 1, trail_bps: 100, reason: "stop_loss" } : { type: "position_levels_removed", account: ME, market: 1, stop_loss: "95000", reason: "stop_loss" },
    ];
    const trailing = "Your trailing stop of 1% at 95,000 on BTC-USD was reached, so the entire position was closed at 94,000.";
    const fixed = "Your stop loss at 95,000 on BTC-USD was reached, so the entire position was closed at 94,000.";
    expect(say([...stopped(true, 7), ...stopped(false, 8)])).toBe(`${trailing} ${fixed} The details are shown in History.`);
    expect(say([...stopped(false, 7), ...stopped(true, 8)])).toBe(`${fixed} ${trailing} The details are shown in History.`);
  });

  it("says a trailing stop an order named could not be set, as a failure that comes before any level", () => {
    const unattached = (reason: "too_many_trails" | "trail_unpriceable"): EngineEvent => ({ type: "position_levels_removed", account: ME, market: 1, trail_bps: 150, reason });
    expect(say([unattached("too_many_trails")])).toBe("The trailing stop of 1.5% named on your BTC-USD order could not be set because this market already holds the most trailing stops it allows. The order was executed without it.");
    expect(say([unattached("trail_unpriceable")])).toBe("The trailing stop of 1.5% named on your BTC-USD order could not be set because no valid starting level could be set from the market price. The order was executed without it.");
    expect(tone([unattached("too_many_trails")])).toBe("error");
    expect(say([triggered(ME, 1, "stop_loss", 7), unattached("too_many_trails")])).toMatch(/^The trailing stop of 1.5%/);
    expect(say([{ type: "position_levels_removed", account: OTHER, market: 1, trail_bps: 150, reason: "too_many_trails" }])).toBeNull();
  });
});
