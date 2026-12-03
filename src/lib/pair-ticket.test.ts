/** Tests for what the deal ticket makes of a pair: the trigger note a hedged leg carries, the single order's hedge preview a pair does not ask for, and whether Place is open. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "./fixed";
import type { AccountModel } from "./models";
import type { PortfolioModel } from "./portfolio";
import { checkPair, type PairDraft } from "./pair";
import { pairListed, pairTriggerNote, placeVerdict, singleOrderPreview } from "./pair-ticket";
import { TRIGGERED_ORDER_NOTE } from "./portfolio-words";
import { btcAt, q } from "./ticket-fixtures";

const market = await btcAt(100_000);
const draft = (patch: Partial<PairDraft> = {}): PairDraft => ({ shape: "breakout", size: "0.5", prices: ["101000", "99000"], ...patch });
const position = (market: number, qty: string) => ({ market, qty: q(qty), entry: 0n, closeout: null, closeFee: null });
/** A hedge as the account read gives it: a BTC-USD long (size 1) against an ETH-USD short, a credit earned, as the ticket-portfolio tests hold one. */
const HEDGED: PortfolioModel = { margin: fixedFromInt(8_000), initialMargin: fixedFromInt(8_000), maintenanceMargin: fixedFromInt(4_000), groups: [{ name: "crypto", members: [1, 2], netNotional: fixedFromInt(25_000), matchedNotional: fixedFromInt(200_000), offset: fixedFromInt(1_000) }] };
const hedged = (): AccountModel => ({
  balance: fixedFromInt(50_000), unfinalised: 0n, equity: fixedFromInt(50_000), margin: fixedFromInt(9_000), orders: [],
  positions: [position(1, "1"), position(2, "-10")], portfolio: HEDGED,
});

describe("the trigger note of a pair", () => {
  it("is carried by a breakout on a hedged long, whose sell stop only reduces it, though its buy stop alone would carry none", () => {
    const check = checkPair(market, draft(), fixedFromInt(1), null);
    expect(check && pairTriggerNote(hedged(), 1, check)).toBe(TRIGGERED_ORDER_NOTE);
  });

  it("is carried by an exit on a hedged long", () => {
    const check = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), fixedFromInt(1), null);
    expect(check && pairTriggerNote(hedged(), 1, check)).toBe(TRIGGERED_ORDER_NOTE);
  });

  it("is carried by neither shape for a position that earns no credit, or for a breakout larger than the position, which reverses it", () => {
    const breakout = checkPair(market, draft({ size: "1" }), fixedFromInt(1), null);
    const plain: AccountModel = { ...hedged(), portfolio: undefined };
    const exit = checkPair(market, draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), fixedFromInt(1), null);
    expect(exit && pairTriggerNote(plain, 1, exit)).toBeNull();
    expect(breakout && pairTriggerNote(plain, 1, breakout)).toBeNull();
    const reversing = checkPair(market, draft({ size: "2" }), fixedFromInt(1), null);
    expect(reversing && pairTriggerNote(hedged(), 1, reversing)).toBeNull();
  });

  it("is none with no account", () => {
    const check = checkPair(market, draft(), 0n, null);
    expect(check && pairTriggerNote(null, 1, check)).toBeNull();
  });
});

describe("the single order's hedge preview", () => {
  it("is asked for while a single order is placed, and never while a pair is, whatever the order's size", () => {
    expect(singleOrderPreview(false, () => "request")).toBe("request");
    expect(singleOrderPreview(true, () => "request")).toBeNull();
    expect(singleOrderPreview(false, () => null)).toBeNull();
  });
});

describe("whether Place is open, and what is listed under it", () => {
  const ready = checkPair(market, draft(), 0n, null);
  const stopped = checkPair(market, draft({ prices: ["99000", "101000"] }), 0n, null);
  const idle = { gate: null, busy: false };
  /** A single order that is stopped, as its unseen fields are while a pair is chosen with Limit as the default order type and no trigger price typed. */
  const unready = { ready: false, problems: ["Enter a trigger price."] };

  it("opens a ready pair whatever the single order's own state, and lists nothing of it", () => {
    expect(placeVerdict({ check: ready, pairing: true, ...idle, single: unready })).toEqual({ canPlace: true, listed: [] });
  });

  it("keeps a pair shut while anything stops it, the ticket is gated or busy, or there is no check", () => {
    const shut = (patch: Partial<Parameters<typeof placeVerdict>[0]>) => placeVerdict({ check: ready, pairing: true, ...idle, single: { ready: true, problems: [] }, ...patch }).canPlace;
    expect([shut({ check: stopped }), shut({ gate: "Connect a wallet to trade." }), shut({ busy: true }), shut({ check: null })]).toEqual([false, false, false, false]);
  });

  it("opens a single order only when it is ready, ungated and idle, and lists its own problems, whatever a pair's check holds", () => {
    expect(placeVerdict({ check: stopped, pairing: false, ...idle, single: { ready: true, problems: [] } })).toEqual({ canPlace: true, listed: [] });
    expect(placeVerdict({ check: ready, pairing: false, ...idle, single: unready })).toEqual({ canPlace: false, listed: ["Enter a trigger price."] });
    expect(placeVerdict({ check: null, pairing: false, gate: "x", busy: false, single: { ready: true, problems: [] } }).canPlace).toBe(false);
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
