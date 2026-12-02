/** Tests for the account notice for an order of a pair of linked orders that went with its partner (from V99). */

import { describe, expect, it } from "vitest";

import type { EngineEvent, StreamMessage } from "../engine/types";
import { describeEvent } from "../messages";
import { accountNotice } from "./account-notice";

const ME = "0xAbC0000000000000000000000000000000000001";
const OTHER = "0x0000000000000000000000000000000000000002";
const message = (events: EngineEvent[]): StreamMessage => ({ offset: "9:0", type: "command", seq: 9, ts: 0, cmd: { type: "tick" }, events });
const symbolOf = (id: number) => (id === 1 ? "BTC-USD" : "ETH-USD");
const notice = (events: EngineEvent[]) => accountNotice(message(events), ME, null, symbolOf);
const filled = (account: string, order_id: number): EngineEvent => ({ type: "fill", account, order_id, market: 1, side: "buy", qty: "0.1", price: "101000", index: "101000", spread_bps: 0, realised_pnl: "0", profit_fee: "0", position: "0.1", liquidation: false } as unknown as EngineEvent);
const cancelled = (account: string, order_id: number, reason: "client" | "unfillable" | "split" | "linked"): EngineEvent => ({ type: "order_cancelled", account, order_id, reason });

describe("the notice for the order a filled order took with it", () => {
  it("says the order was executed and its partner cancelled, as a status", () => {
    expect(notice([filled(ME, 7), cancelled(ME, 8, "linked")])).toEqual({ text: "Order 7 was executed, so the order paired with it, order 8, has been cancelled.", tone: "info" });
  });

  it("names the fill even when other events lie between it and the partner's cancel", () => {
    const removed: EngineEvent = { type: "position_levels_removed", account: ME, market: 1, reason: "closed" };
    expect(notice([filled(ME, 7), removed, cancelled(ME, 8, "linked")])?.text).toBe("Order 7 was executed, so the order paired with it, order 8, has been cancelled.");
  });

  it("tells each pair of a message from its own fill, and none of another account's", () => {
    const events = [filled(ME, 7), cancelled(ME, 8, "linked"), filled(OTHER, 11), cancelled(OTHER, 12, "linked"), filled(ME, 20), cancelled(ME, 21, "linked")];
    expect(notice(events)?.text).toBe("Order 7 was executed, so the order paired with it, order 8, has been cancelled. Order 20 was executed, so the order paired with it, order 21, has been cancelled.");
    expect(notice([filled(OTHER, 11), cancelled(OTHER, 12, "linked")])).toBeNull();
  });
});

describe("the notice for a pair whose order could not be filled", () => {
  it("says both orders were cancelled, once, as a failure", () => {
    expect(notice([cancelled(ME, 7, "unfillable"), cancelled(ME, 8, "linked")])).toEqual({ text: "Order 7 could not be filled, so it and the order paired with it, order 8, have been cancelled.", tone: "error" });
  });

  it("still counts an order of no pair that could not be filled beside it", () => {
    expect(notice([cancelled(ME, 7, "unfillable"), cancelled(ME, 8, "linked"), cancelled(ME, 5, "unfillable")])?.text).toBe("Order 5 could not be filled, so it has been cancelled. Order 7 could not be filled, so it and the order paired with it, order 8, have been cancelled.");
  });

  it("says a share split took the order, and its partner with it", () => {
    expect(notice([cancelled(ME, 7, "split"), cancelled(ME, 8, "linked")])).toEqual({ text: "Order 7 was cancelled because of a change to the share, so the order paired with it, order 8, has been cancelled too.", tone: "error" });
  });
});

describe("the notice for a pair the trader cancelled", () => {
  it("says nothing, since Orders shows both gone, whether one leg or both were named", () => {
    expect(notice([cancelled(ME, 7, "client"), cancelled(ME, 8, "linked")])).toBeNull();
    expect(notice([cancelled(ME, 7, "client"), cancelled(ME, 8, "client")])).toBeNull();
  });

  it("does not hide a cancel the market made in the same message", () => {
    expect(notice([cancelled(ME, 7, "client"), cancelled(ME, 8, "linked"), cancelled(ME, 5, "unfillable")])?.text).toBe("Order 5 could not be filled, so it has been cancelled.");
  });
});

describe("the history line for an order cancelled with its pair", () => {
  const line = (reason: "client" | "unfillable" | "linked") => describeEvent(cancelled(ME, 8, reason), symbolOf);

  it("says it went with the order paired with it, and shows no engine word", () => {
    expect(line("linked")).toBe("Order 8 cancelled with the order paired with it");
    expect(line("linked")).not.toMatch(/linked|oco/i);
  });

  it("leaves the other cancels as they were", () => {
    expect(line("client")).toBe("Order 8 cancelled");
    expect(line("unfillable")).toBe("Order 8 could not be filled and was cancelled");
  });
});
