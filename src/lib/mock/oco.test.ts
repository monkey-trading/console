/** Tests for the mock's pairs of linked orders, which follow the engine's V99 rules: both legs or neither, a partner that goes with its leg, and two places. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, OcoLeg, OcoRequest } from "../engine/types";
import { PAIRS_PROTOCOL } from "../pair";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { createMockNode, type MockNode } from "./index";
import { auth, funded, ME, order, START, types } from "./test-helpers";

const mid = (node: MockNode, market = 1): Fixed => node.client.state.markets.get(market)?.mid ?? 0n;
/** `bps` of the mid away from it, as a wire decimal. */
const off = (node: MockNode, bps: number, market = 1): string => fixedToWire(mid(node, market) + (mid(node, market) * BigInt(bps)) / 10_000n);
const leg = (client_id: number, side: "buy" | "sell", kind: "limit" | "stop", price: string, extra: Partial<OcoLeg> = {}): OcoLeg => ({ client_id, market: 1, side, qty: "0.1", kind: { kind, price }, ...extra });
const place = (node: MockNode, legs: [OcoLeg, OcoLeg]) => node.client.placeOco({ account: ME, legs, auth: auth(node) } satisfies OcoRequest);
/** A breakout pair a percent either side of the mid. */
const breakout = (node: MockNode) => place(node, [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", off(node, -100))]);
const nonceOf = (node: MockNode) => node.client.state.account(ME).nextNonce;
const rejection = (events: EngineEvent[]) => events.find((e) => e.type === "order_rejected");
const accepted = (events: EngineEvent[]) => events.flatMap((e) => (e.type === "order_accepted" ? [e.order_id] : []));
const cancels = (events: EngineEvent[]) => events.flatMap((e) => (e.type === "order_cancelled" ? [[e.order_id, e.reason] as const] : []));
/** Moves BTC-USD's mid to `to` and lets one tick trigger what it reaches, returning the events the tick sequenced. */
function moveTo(node: MockNode, to: Fixed): EngineEvent[] {
  const runtime = node.client.state.markets.get(1);
  if (runtime === undefined) throw new Error("BTC-USD is listed");
  runtime.mid = to;
  const seen: EngineEvent[] = [];
  node.client.subscribe((m) => seen.push(...m.events));
  node.client.tick(node.client.state.now + 1_000);
  return seen;
}

describe("the version the mock states", () => {
  it("is one from which the console offers a pair, so the mock build shows the choice", async () => {
    const node = await funded(1_000);
    expect(await node.client.protocolVersion()).toBeGreaterThanOrEqual(PAIRS_PROTOCOL);
  });
});

describe("placing a pair", () => {
  it("rests both legs on one nonce, each naming the other as its link in the account read", async () => {
    const node = await funded(100_000);
    const before = nonceOf(node);
    const result = await breakout(node);
    const [first, second] = accepted(result.events);
    expect(types(result.events)).toEqual(["order_accepted", "order_accepted"]);
    expect(first).toBeDefined();
    expect(nonceOf(node)).toBe(before + 1);
    const orders = (await node.client.account(ME)).orders;
    expect(Object.values(orders).map((o) => [o.order_id, o.link, o.client_id])).toEqual([[first, second, 1], [second, first, 2]]);
  });

  it("is refused whole, naming the leg, for a market leg, legs in two markets, or a price the engine does not take", async () => {
    const node = await funded(100_000);
    const market = { ...leg(1, "buy", "stop", off(node, 100)), kind: { kind: "market", quoted: off(node, 0) } } as unknown as OcoLeg;
    expect(rejection((await place(node, [market, leg(2, "sell", "stop", off(node, -100))])).events)).toEqual({ type: "order_rejected", account: ME, client_id: 1, reason: { kind: "invalid_order", reason: "a pair rests limit and stop orders" } });
    expect(rejection((await place(node, [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", off(node, -100, 2), { market: 2 })])).events)).toMatchObject({ client_id: 2, reason: { kind: "invalid_order", reason: "the legs of a pair name one market" } });
    expect(rejection((await place(node, [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", "0")])).events)).toMatchObject({ client_id: 2, reason: { kind: "invalid_order", reason: "trigger price" } });
    expect(rejection((await place(node, [leg(1, "buy", "stop", off(node, 100), { qty: "0" }), leg(2, "sell", "stop", off(node, -100))])).events)).toMatchObject({ client_id: 1, reason: { kind: "invalid_amount" } });
    expect(node.client.state.account(ME).orders.size).toBe(0);
  });

  it("is refused for a leg below the market's minimum order value, as a single order is, and rests neither", async () => {
    const node = await funded(100_000);
    const result = await place(node, [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", off(node, -100), { qty: "0.000001" })]);
    expect(rejection(result.events)).toMatchObject({ client_id: 2, reason: { kind: "invalid_order" } });
    expect(node.client.state.account(ME).orders.size).toBe(0);
  });

  it("needs two places: an account with one left is refused naming the second leg, and a single order takes the last", async () => {
    const node = await funded(100_000);
    // Tier 0 rests 25 orders.
    for (let n = 0; n < 24; n += 1) await order(node, "0.1", "buy", { client_id: 100 + n, kind: { kind: "limit", price: off(node, -5000) } });
    expect(node.client.state.account(ME).orders.size).toBe(24);
    const refused = await breakout(node);
    expect(rejection(refused.events)).toEqual({ type: "order_rejected", account: ME, client_id: 2, reason: { kind: "tier_order_limit", tier: 0, max: 25 } });
    expect(node.client.state.account(ME).orders.size).toBe(24);
    expect(types((await order(node, "0.1", "buy", { client_id: 200, kind: { kind: "limit", price: off(node, -5000) } })).events)).toEqual(["order_accepted"]);
    // None left: the second leg is named still.
    expect(rejection((await breakout(node)).events)).toMatchObject({ client_id: 2, reason: { kind: "tier_order_limit" } });
  });

  it("is refused before anything rests for an account that has not declared its eligibility", async () => {
    const node = createMockNode(START);
    await expect(node.client.placeOco({ account: ME, legs: [leg(1, "buy", "stop", "1"), leg(2, "sell", "stop", "1")], auth: auth(node) })).rejects.toMatchObject({ status: 403 });
    expect(node.client.state.account(ME).orders.size).toBe(0);
  });

  it("refuses a stale nonce and rests neither leg", async () => {
    const node = await funded(100_000);
    const stale = auth(node);
    await order(node, "0.01", "buy");
    await expect(node.client.placeOco({ account: ME, legs: [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", off(node, -100))], auth: stale })).rejects.toMatchObject({ status: 409, reject: { kind: "invalid_nonce" } });
    expect(node.client.state.account(ME).orders.size).toBe(0);
  });

  it("fills a leg the price has already reached at once, in the same answer, and cancels the other", async () => {
    const node = await funded(100_000);
    // A buy stop under the mid is reached the moment it rests.
    const result = await place(node, [leg(1, "buy", "stop", off(node, -100)), leg(2, "sell", "stop", off(node, -200))]);
    const [first, second] = accepted(result.events);
    expect(types(result.events)).toEqual(["order_accepted", "order_accepted", "fill", "order_cancelled"]);
    expect(cancels(result.events)).toEqual([[second, "linked"]]);
    expect(result.events.find((e) => e.type === "fill")).toMatchObject({ order_id: first });
    expect(node.client.state.account(ME).orders.size).toBe(0);
  });
});

describe("a pair that rests", () => {
  it("cancels the sell stop when the buy stop fills, in the log after the fill, and the long is held", async () => {
    const node = await funded(100_000);
    const [buy, sell] = accepted((await breakout(node)).events);
    const seen = moveTo(node, mid(node) + mid(node) / 50n);
    expect(types(seen).filter((t) => t === "fill" || t === "order_cancelled")).toEqual(["fill", "order_cancelled"]);
    expect(seen.find((e) => e.type === "fill")).toMatchObject({ order_id: buy });
    expect(cancels(seen)).toEqual([[sell, "linked"]]);
    const account = await node.client.account(ME);
    expect(account.orders).toEqual({});
    expect(fixedFromWire(account.positions["1"]?.qty ?? "0")).toBeGreaterThan(0n);
  });

  it("cancels the buy stop when the sell stop fills, leaving a short", async () => {
    const node = await funded(100_000);
    const [buy, sell] = accepted((await breakout(node)).events);
    const seen = moveTo(node, mid(node) - mid(node) / 50n);
    expect(seen.find((e) => e.type === "fill")).toMatchObject({ order_id: sell });
    expect(cancels(seen)).toEqual([[buy, "linked"]]);
    expect(fixedFromWire((await node.client.account(ME)).positions["1"]?.qty ?? "0")).toBeLessThan(0n);
  });

  it("cancels both when either is cancelled, the one named as the client's and its partner as linked, on one nonce", async () => {
    const node = await funded(100_000);
    const [buy, sell] = accepted((await breakout(node)).events);
    const before = nonceOf(node);
    const result = await node.client.cancelOrder({ account: ME, order_id: sell as number, auth: auth(node) });
    expect(cancels(result.events)).toEqual([[sell, "client"], [buy, "linked"]]);
    expect(node.client.state.account(ME).orders.size).toBe(0);
    expect(nonceOf(node)).toBe(before + 1);
  });

  it("is cancelled by cancel-all as two legs, each as the client's, with no linked cancel", async () => {
    const node = await funded(100_000);
    const [buy, sell] = accepted((await breakout(node)).events);
    const result = await node.client.cancelAll({ account: ME, auth: auth(node) });
    expect(cancels(result.events)).toEqual([[buy, "client"], [sell, "client"]]);
  });

  it("cancels the stop loss when a take profit fills a long, clamped to the position, and closes it", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const exits: [OcoLeg, OcoLeg] = [leg(1, "sell", "limit", off(node, 200), { reduce_only: true, qty: "0.5" }), leg(2, "sell", "stop", off(node, -200), { reduce_only: true, qty: "0.5" })];
    const [take, stop] = accepted((await place(node, exits)).events);
    const seen = moveTo(node, mid(node) + mid(node) / 25n);
    const fill = seen.find((e) => e.type === "fill");
    expect(fill).toMatchObject({ order_id: take, qty: "0.1" });
    expect(cancels(seen)).toEqual([[stop, "linked"]]);
    expect((await node.client.account(ME)).positions["1"]).toBeUndefined();
  });

  it("cancels both, the leg as unfillable and its partner as linked, when the position its exits reduce has gone", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const [take, stop] = accepted((await place(node, [leg(1, "sell", "limit", off(node, 200), { reduce_only: true }), leg(2, "sell", "stop", off(node, -200), { reduce_only: true })])).events);
    await order(node, "0.1", "sell");
    expect((await node.client.account(ME)).positions["1"]).toBeUndefined();
    const seen = moveTo(node, mid(node) - mid(node) / 25n);
    expect(types(seen).filter((t) => t === "fill")).toEqual([]);
    expect(cancels(seen)).toEqual([[stop, "unfillable"], [take, "linked"]]);
  });

  it("works through its legs in order, so one price reaching both fills the first and cancels the second", async () => {
    const node = await funded(100_000);
    const [first, second] = accepted((await breakout(node)).events);
    // Both stops become reachable at once by moving a leg's price: put the sell stop above the new mid too.
    const orders = node.client.state.account(ME).orders;
    const sell = orders.get(second as number);
    if (sell === undefined) throw new Error("the sell stop rests");
    orders.set(second as number, { ...sell, kind: { kind: "stop", price: off(node, 500) } });
    const seen = moveTo(node, mid(node) + mid(node) / 25n);
    expect(seen.find((e) => e.type === "fill")).toMatchObject({ order_id: first });
    expect(cancels(seen)).toEqual([[second, "linked"]]);
  });
});

describe("a pair signed by a session key", () => {
  it("is admitted on the key's own nonce sequence, as an order is", async () => {
    const node = await funded(100_000);
    const key = "0xdef0000000000000000000000000000000000002";
    await node.client.registerSessionKey({ account: ME, session_key: key, expires_at: node.client.state.now + 3_600_000, auth: auth(node) });
    // The account's own sequence first, so the key's nonce is told from it.
    await order(node, "0.01", "buy");
    const result = await node.client.placeOco({ account: ME, legs: [leg(1, "buy", "stop", off(node, 100)), leg(2, "sell", "stop", off(node, -100))], auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"cd".repeat(65)}` } });
    expect(types(result.events)).toEqual(["order_accepted", "order_accepted"]);
    expect((await node.client.nonce(key)).next_nonce).toBe(1);
  });
});
