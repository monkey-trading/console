/** Tests for what the deal ticket makes of a pair: the trigger note a hedged leg carries, the single order's hedge preview a pair does not ask for, and whether Place is open. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "./fixed";
import type { AccountModel } from "./models";
import { checkPair, type PairDraft } from "./pair";
import { pairListed, pairPlaceable, pairTriggerNote, previewFor } from "./pair-ticket";
import { TRIGGERED_ORDER_NOTE } from "./portfolio-words";
import { btcAt } from "./ticket-fixtures";

const market = await btcAt(100_000);
const draft = (patch: Partial<PairDraft> = {}): PairDraft => ({ shape: "breakout", size: "0.5", prices: ["101000", "99000"], ...patch });
/** An account holding a long in BTC-USD that sits in an offset group earning a credit, so a leg that reduces it carries the trigger note. */
const hedged = (qty: number): AccountModel => ({
  balance: fixedFromInt(10_000), unfinalised: 0n, equity: fixedFromInt(10_000), margin: 0n, orders: [],
  positions: [{ market: 1, qty: fixedFromInt(qty), entry: fixedFromInt(99_000), closeout: null, closeFee: null }],
  portfolio: { margin: 0n, initialMargin: 0n, maintenanceMargin: 0n, groups: [{ name: "crypto", members: [1, 2], netNotional: fixedFromInt(100_000), matchedNotional: fixedFromInt(50_000), offset: fixedFromInt(100) }] },
});

describe("the trigger note of a pair", () => {
  it("is carried by a breakout on a hedged long, whose sell stop only reduces it, though its buy stop alone would carry none", () => {
    const check = checkPair(market, draft(), fixedFromInt(1), null);
    expect(check && pairTriggerNote(hedged(1), 1, check)).toBe(TRIGGERED_ORDER_NOTE);
  });

  it("is carried by an exit on a hedged long", () => {
    const check = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), fixedFromInt(1), null);
    expect(check && pairTriggerNote(hedged(1), 1, check)).toBe(TRIGGERED_ORDER_NOTE);
  });

  it("is carried by neither shape for a position that earns no credit, or for a breakout larger than the position, which reverses it", () => {
    const plain: AccountModel = { ...hedged(1), portfolio: undefined };
    const exit = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), fixedFromInt(1), null);
    expect(exit && pairTriggerNote(plain, 1, exit)).toBeNull();
    const reversing = checkPair(market, draft({ size: "2" }), fixedFromInt(1), null);
    expect(reversing && pairTriggerNote(hedged(1), 1, reversing)).toBeNull();
  });

  it("is none with no account", () => {
    const check = checkPair(market, draft(), 0n, null);
    expect(check && pairTriggerNote(null, 1, check)).toBeNull();
  });
});

describe("the single order's hedge preview", () => {
  it("is asked for while a single order is placed, and never while a pair is", () => {
    expect(previewFor(false, () => "request")).toBe("request");
    expect(previewFor(true, () => "request")).toBeNull();
  });
});

describe("whether Place is open for a pair", () => {
  const ready = checkPair(market, draft(), 0n, null);
  const stopped = checkPair(market, draft({ prices: ["99000", "101000"] }), 0n, null);

  it("needs nothing stopping the pair, no gate, and no request in flight, whatever the single order's own problems", () => {
    expect(pairPlaceable(ready, { gate: null, busy: false })).toBe(true);
    expect(pairPlaceable(stopped, { gate: null, busy: false })).toBe(false);
    expect(pairPlaceable(ready, { gate: "Connect a wallet to trade.", busy: false })).toBe(false);
    expect(pairPlaceable(ready, { gate: null, busy: true })).toBe(false);
    expect(pairPlaceable(null, { gate: null, busy: false })).toBe(false);
  });
});

describe("what is listed under a pair's Place button", () => {
  const limits = { tier: 0, bestPriceBound: null, leverage: null, weekendSets: false, orderLimit: 4, resting: 3, levelSlots: 0 };

  it("is the problem of the whole pair, such as too few working order places, and not a field's own", () => {
    expect(pairListed(checkPair(market, draft(), 0n, limits))).toEqual([expect.stringContaining("a pair needs two free places")]);
    expect(pairListed(checkPair(market, draft({ prices: ["99000", ""] }), 0n, null))).toEqual([]);
    expect(pairListed(null)).toEqual([]);
  });
});
