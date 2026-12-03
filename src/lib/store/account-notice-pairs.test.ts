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
    expect(notice([cancelled(ME, 7, "split"), cancelled(ME, 8, "linked")])).toEqual({ text: "Order 7 was cancelled because of a share split, so the order paired with it, order 8, has been cancelled too.", tone: "error" });
  });
});

describe("the notice when the events are not in the order of cause and effect", () => {
  it("names a split from the cancel that follows a lower leg's linked cancel", () => {
    expect(notice([cancelled(ME, 7, "linked"), cancelled(ME, 8, "split")])).toEqual({ text: "Order 8 was cancelled because of a share split, so the order paired with it, order 7, has been cancelled too.", tone: "error" });
  });

  it("tells two pairs of one split each from its own cancel, by their order ids", () => {
    const events = [cancelled(ME, 3, "split"), cancelled(ME, 4, "linked"), cancelled(ME, 5, "linked"), cancelled(ME, 6, "split")];
    expect(notice(events)?.text).toBe("Order 3 was cancelled because of a share split, so the order paired with it, order 4, has been cancelled too. Order 6 was cancelled because of a share split, so the order paired with it, order 5, has been cancelled too.");
  });

  it("pairs each linked cancel with the order the account held it linked with, whatever the ids beside it", () => {
    const links = new Map([[3, 4], [4, 3], [5, 6], [6, 5], [8, 9], [9, 8]]);
    const told = (events: EngineEvent[]) => accountNotice(message(events), ME, null, symbolOf, (id) => links.get(id))?.text;
    const events = [cancelled(ME, 3, "linked"), cancelled(ME, 4, "split"), cancelled(ME, 5, "linked"), cancelled(ME, 6, "split")];
    expect(told(events)).toBe("Order 4 was cancelled because of a share split, so the order paired with it, order 3, has been cancelled too. Order 6 was cancelled because of a share split, so the order paired with it, order 5, has been cancelled too.");
    // A single order numbered next to a pair is no one's partner.
    expect(told([cancelled(ME, 7, "split"), cancelled(ME, 8, "linked"), cancelled(ME, 9, "split")])).toBe("Order 7 was cancelled because of a share split. Order 9 was cancelled because of a share split, so the order paired with it, order 8, has been cancelled too.");
  });

  it("gives a cause to one linked cancel only when the links are no longer known", () => {
    const events = [cancelled(ME, 3, "linked"), cancelled(ME, 4, "split"), cancelled(ME, 5, "linked"), cancelled(ME, 6, "split")];
    expect(notice(events)?.text).toBe("Order 4 was cancelled because of a share split, so the order paired with it, order 3, has been cancelled too. Order 6 was cancelled because of a share split, so the order paired with it, order 5, has been cancelled too.");
  });

  it("names no partner when two unclaimed orders lie next to a linked cancel and the links are unknown, and leaves both as the plain cancels they are", () => {
    const text = notice([cancelled(ME, 3, "split"), cancelled(ME, 4, "linked"), cancelled(ME, 5, "split")])?.text;
    expect(text).toBe("Orders 3, 5 were cancelled because of a share split. Order 4 has been cancelled because the order paired with it was cancelled.");
    // The same events with the links known name the partner.
    const known = accountNotice(message([cancelled(ME, 3, "split"), cancelled(ME, 4, "linked"), cancelled(ME, 5, "split")]), ME, null, symbolOf, (id) => (id === 4 ? 5 : id === 5 ? 4 : undefined))?.text;
    expect(known).toBe("Order 3 was cancelled because of a share split. Order 5 was cancelled because of a share split, so the order paired with it, order 4, has been cancelled too.");
  });

  it("does not take a fill that follows a linked cancel for its cause, so a pair's fill is still named beside another order's", () => {
    expect(notice([filled(ME, 7), cancelled(ME, 8, "linked"), filled(ME, 9)])).toEqual({ text: "Order 7 was executed, so the order paired with it, order 8, has been cancelled.", tone: "info" });
    expect(notice([filled(ME, 7), cancelled(ME, 8, "linked"), cancelled(ME, 9, "unfillable")])?.text).toBe("Order 9 could not be filled, so it has been cancelled. Order 7 was executed, so the order paired with it, order 8, has been cancelled.");
  });

  it("counts the neighbours by order, so a closing slice's fill and its cancel are one cause", () => {
    expect(notice([filled(ME, 7), cancelled(ME, 7, "unfillable"), cancelled(ME, 8, "linked")])?.text).toBe("Order 7 could not be filled, so it and the order paired with it, order 8, have been cancelled.");
  });

  it("does not pair a linked cancel with an order whose id is not next to it", () => {
    expect(notice([filled(ME, 20), cancelled(ME, 8, "linked")])?.text).toBe("Order 8 has been cancelled because the order paired with it was cancelled.");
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

describe("the notice and history line for an order a share split cancelled that is no pair's", () => {
  it("say a share split took it, not that it could not be filled", () => {
    expect(notice([cancelled(ME, 7, "split")])).toEqual({ text: "Order 7 was cancelled because of a share split.", tone: "error" });
    expect(notice([cancelled(ME, 7, "split"), cancelled(ME, 9, "split")])?.text).toBe("Orders 7, 9 were cancelled because of a share split.");
    expect(describeEvent(cancelled(ME, 7, "split"), symbolOf)).toBe("Order 7 cancelled because of a share split");
  });
});
