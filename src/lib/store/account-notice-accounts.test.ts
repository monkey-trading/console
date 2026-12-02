/** Tests for the account notice of a wallet with sub-accounts: it hears of every account the wallet owns, and names the account once the wallet owns more than one. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, StreamMessage } from "../engine/types";
import { accountNotice } from "./account-notice";

const MAIN = "0xabc0000000000000000000000000000000000001";
const SUB1 = "0x0000000000000000000000000000000000000011";
const SUB2 = "0x0000000000000000000000000000000000000022";
const STRANGER = "0x0000000000000000000000000000000000000099";
const message = (events: EngineEvent[]): StreamMessage => ({ offset: "9:0", type: "command", seq: 9, ts: 0, cmd: { type: "tick" }, events });
const symbolOf = () => "BTC-USD";
const names: Record<string, string> = { [MAIN]: "Main account", [SUB1]: "Sub-account 1", [SUB2]: "Sub-account 2" };
const say = (events: EngineEvent[], nameOf: (account: string) => string | null = (a) => names[a] ?? null) => accountNotice(message(events), [MAIN, SUB1, SUB2], null, symbolOf, nameOf)?.text ?? null;
const closeOut = (account: string): EngineEvent => ({ type: "close_out", account, equity: "1", margin: "10" });
const cancelled = (account: string, id: number): EngineEvent => ({ type: "order_cancelled", account, order_id: id, reason: "unfillable" });

describe("accountNotice for a wallet's accounts", () => {
  it("hears a close-out in a sub-account the terminal is not acting for, and names it", () => {
    expect(say([closeOut(SUB2)])).toMatch(/^In Sub-account 2: Your positions were closed out/);
  });

  it("names the main account too once the wallet has sub-accounts", () => {
    expect(say([cancelled(MAIN, 4)])).toBe("In Main account: Order 4 could not be filled, so it has been cancelled.");
  });

  it("names every account a message is about, once each", () => {
    expect(say([cancelled(SUB1, 4), cancelled(SUB2, 5), cancelled(SUB1, 6)])).toBe("In Sub-account 1 and Sub-account 2: Orders 4, 5, 6 could not be filled, so they have been cancelled.");
  });

  it("names nothing for a wallet with no sub-accounts, and hears nothing of another wallet's accounts", () => {
    expect(say([cancelled(MAIN, 4)], () => null)).toBe("Order 4 could not be filled, so it has been cancelled.");
    expect(say([closeOut(STRANGER)])).toBeNull();
  });

  it("names a stop that closed a position in the account it belongs to", () => {
    const stop: EngineEvent = { type: "position_level_triggered", account: SUB1, market: 1, level: "stop_loss", price: "95000", order_id: 7 };
    expect(say([stop])).toBe("In Sub-account 1: Your stop loss at 95,000 on BTC-USD was reached, so the entire position was closed. The details are shown in History.");
  });
});
