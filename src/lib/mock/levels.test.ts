/** Tests for the mock's take-profit and stop-loss levels as the engine's V79 sets them: on an order, by a request, and their checks. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, OrderRequest } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { nearestTrail, trailStopAt } from "../levels";
import { followTrails } from "./level-state";
import { closingPrice } from "./levels";
import type { MockNode } from "./index";
import { auth, funded, ME, order, types } from "./test-helpers";

/** BTC-USD's mid now. */
const mid = (node: MockNode, market = 1): Fixed => node.client.state.markets.get(market)?.mid ?? 0n;
/** `bps` of the mid away from it, as a wire decimal. */
const off = (node: MockNode, bps: number, market = 1): string => fixedToWire(mid(node, market) + (mid(node, market) * BigInt(bps)) / 10_000n);

/** A market order naming `levels`. */
const withLevels = (node: MockNode, qty: string, side: "buy" | "sell", levels: Pick<OrderRequest, "take_profit" | "stop_loss" | "trail_bps" | "reduce_only">, market = 1) => order(node, qty, side, levels, market);

/** The levels request, signed by `ME`. */
const setLevels = (node: MockNode, levels: { take_profit?: string; stop_loss?: string; trail_bps?: number }, market = 1) => node.client.setPositionLevels({ account: ME, market, ...levels, auth: auth(node) });

const rejection = (events: EngineEvent[]) => events.find((e) => e.type === "order_rejected");

describe("an order naming levels", () => {
  it("attaches them to the position it opens, and the account read lists them", async () => {
    const node = await funded(100_000);
    const [take, stop] = [off(node, 200), off(node, -200)];
    const result = await withLevels(node, "0.1", "buy", { take_profit: take, stop_loss: stop });
    expect(types(result.events)).toEqual(["order_accepted", "fill", "position_levels_set"]);
    expect(result.events[2]).toEqual({ type: "position_levels_set", account: ME, market: 1, take_profit: take, stop_loss: stop });
    expect((await node.client.account(ME)).levels).toEqual({ 1: { take_profit: take, stop_loss: stop } });
  });

  it("is refused, before anything is booked, for a level within the minimum distance of the closing price", async () => {
    const node = await funded(100_000);
    // 30 bps is BTC-USD's distance; 10 bps above the mid is closer than that beyond the bid the long would close at.
    const result = await withLevels(node, "0.1", "buy", { take_profit: off(node, 10) });
    const reason = rejection(result.events);
    expect(reason).toMatchObject({ type: "order_rejected", reason: { kind: "level_too_close", level: off(node, 10), min_distance_bps: 30 } });
    expect(reason?.type === "order_rejected" && reason.reason.kind === "level_too_close" ? fixedFromWire(reason.reason.reference) : null).toBe(closingPrice(node.client.state, ME, 1, 100_000_000n));
    expect((await node.client.account(ME)).positions).toEqual({});
  });

  it("is refused for a stop loss on the wrong side of the closing price", async () => {
    const node = await funded(100_000);
    const result = await withLevels(node, "0.1", "buy", { stop_loss: off(node, 100) });
    expect(rejection(result.events)).toMatchObject({ reason: { kind: "level_too_close", level: off(node, 100) } });
  });

  it("is refused when it is reduce-only, as it opens nothing for the levels to protect", async () => {
    const node = await funded(100_000);
    await order(node, "0.2", "buy");
    const result = await withLevels(node, "0.1", "sell", { take_profit: off(node, -200), reduce_only: true });
    expect(rejection(result.events)).toMatchObject({ reason: { kind: "invalid_order", reason: "a reduce-only order names no levels" } });
  });

  it("drops the levels of an order that leaves no position on its side, saying so", async () => {
    const node = await funded(100_000);
    await order(node, "0.2", "buy");
    const result = await withLevels(node, "0.1", "sell", { take_profit: off(node, -200) });
    expect(types(result.events)).toEqual(["order_accepted", "fill", "position_levels_removed"]);
    expect(result.events[2]).toMatchObject({ take_profit: off(node, -200), reason: "not_opened" });
    expect((await node.client.account(ME)).levels).toBeUndefined();
  });

  it("on an add keeps the level it leaves out and measures only the one it moves", async () => {
    const node = await funded(100_000);
    const take = off(node, 200);
    await withLevels(node, "0.1", "buy", { take_profit: take, stop_loss: off(node, -200) });
    const stop = off(node, -300);
    const result = await withLevels(node, "0.1", "buy", { stop_loss: stop });
    expect(result.events.at(-1)).toEqual({ type: "position_levels_set", account: ME, market: 1, take_profit: take, stop_loss: stop });
  });

  it("on a working order waits with it, measured from its own price, and attaches when it fills", async () => {
    const node = await funded(100_000);
    const trigger = mid(node) - mid(node) / 100n;
    const at = (bps: number) => fixedToWire(trigger + (trigger * BigInt(bps)) / 10_000n);
    const tooClose = await order(node, "0.1", "buy", { kind: { kind: "limit", price: fixedToWire(trigger) }, stop_loss: at(-10) });
    expect(rejection(tooClose.events)).toMatchObject({ reason: { kind: "level_too_close", reference: fixedToWire(trigger) } });
    const rested = await order(node, "0.1", "buy", { kind: { kind: "limit", price: fixedToWire(trigger) }, take_profit: at(300), stop_loss: at(-300) });
    expect(types(rested.events)).toEqual(["order_accepted"]);
    expect(Object.values((await node.client.account(ME)).orders)[0]).toMatchObject({ take_profit: at(300), stop_loss: at(-300) });
    const runtime = node.client.state.markets.get(1);
    if (runtime === undefined) throw new Error("BTC-USD is listed");
    runtime.mid = trigger - trigger / 100n; // 1% under the trigger, past any spread the move adds
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    expect(types(seen)).toEqual(expect.arrayContaining(["fill", "position_levels_set"]));
    expect((await node.client.account(ME)).levels).toEqual({ 1: { take_profit: at(300), stop_loss: at(-300) } });
  });
});

describe("the levels request", () => {
  it("sets, moves and removes a position's levels, each change one event", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const [take, stop] = [off(node, 200), off(node, -200)];
    expect((await setLevels(node, { take_profit: take, stop_loss: stop })).events).toEqual([{ type: "position_levels_set", account: ME, market: 1, take_profit: take, stop_loss: stop }]);
    // A level the request leaves out is removed.
    expect((await setLevels(node, { stop_loss: off(node, -300) })).events).toEqual([{ type: "position_levels_set", account: ME, market: 1, stop_loss: off(node, -300) }]);
    expect((await setLevels(node, {})).events).toEqual([{ type: "position_levels_set", account: ME, market: 1 }]);
    expect((await node.client.account(ME)).levels).toBeUndefined();
  });

  it("measures only a level it moves: one held unchanged passes though the price has come within the distance", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const take = off(node, 200);
    await setLevels(node, { take_profit: take });
    const runtime = node.client.state.markets.get(1);
    if (runtime === undefined) throw new Error("BTC-USD is listed");
    runtime.mid = fixedFromWire(take) - fixedFromWire(take) / 1_000n; // 10 bps under the take profit
    expect(types((await setLevels(node, { take_profit: take, stop_loss: off(node, -200) })).events)).toEqual(["position_levels_set"]);
    expect(rejection((await setLevels(node, { take_profit: off(node, 10) })).events)).toMatchObject({ client_id: 0, reason: { kind: "level_too_close" } });
  });

  it("is refused with no position, a level out of range, or an unknown market", async () => {
    const node = await funded(100_000);
    expect(rejection((await setLevels(node, { take_profit: off(node, 200) })).events)).toMatchObject({ client_id: 0, reason: { kind: "invalid_order", reason: "no position to set levels on" } });
    await order(node, "0.1", "buy");
    expect(rejection((await setLevels(node, { take_profit: "0" })).events)).toMatchObject({ reason: { kind: "invalid_order", reason: "level out of range" } });
    expect(rejection((await setLevels(node, { take_profit: "1" }, 99)).events)).toMatchObject({ reason: { kind: "unknown_market" } });
  });
});

describe("working order slots", () => {
  it("count a market's take profit and stop loss as one, refusing a first pair or an order past the tier's limit", async () => {
    const node = await funded(100_000);
    await withLevels(node, "0.1", "buy", { take_profit: off(node, 200), stop_loss: off(node, -200) });
    // Tier 0 allows 25 working orders: the BTC-USD pair is one, so 24 limits fill the rest.
    for (let i = 0; i < 24; i += 1) expect(types((await order(node, "0.1", "buy", { kind: { kind: "limit", price: "1000" } })).events)).toEqual(["order_accepted"]);
    expect(rejection((await withLevels(node, "1", "buy", { stop_loss: off(node, -200, 2) }, 2)).events)).toMatchObject({ reason: { kind: "tier_order_limit", tier: 0, max: 25 } });
    expect(rejection((await order(node, "0.1", "buy", { kind: { kind: "limit", price: "1000" } })).events)).toMatchObject({ reason: { kind: "tier_order_limit", tier: 0, max: 25 } });
    // Moving the levels a position already holds needs no new slot.
    expect(types((await setLevels(node, { take_profit: off(node, 300) })).events)).toEqual(["position_levels_set"]);
  });
});

describe("a trailing stop", () => {
  const runtimeOf = (node: MockNode) => {
    const runtime = node.client.state.markets.get(1);
    if (runtime === undefined) throw new Error("BTC-USD is listed");
    return runtime;
  };
  const best = (node: MockNode) => node.client.state.account(ME).trailBest.get(1);
  const read = async (node: MockNode) => (await node.client.account(ME)).levels?.[1];

  it("attaches to the position an order opens at the market's index, and the account read gives its distance and where it stands", async () => {
    const node = await funded(100_000);
    const start = mid(node);
    const result = await withLevels(node, "0.1", "buy", { trail_bps: 100 });
    expect(types(result.events)).toEqual(["order_accepted", "fill", "position_levels_set"]);
    expect(result.events[2]).toEqual({ type: "position_levels_set", account: ME, market: 1, trail_bps: 100 });
    expect(best(node)).toBe(start);
    expect(await read(node)).toEqual({ trail_bps: 100, trailing_stop: fixedToWire(trailStopAt(true, start, 100)) });
  });

  it("is refused outside the market's limits, naming them, for a market order, a working order and a request", async () => {
    const node = await funded(100_000);
    const outside = (bps: number) => ({ reason: { kind: "trail_out_of_range", bps, min_bps: 30, max_bps: 5_000 } });
    expect(rejection((await withLevels(node, "0.1", "buy", { trail_bps: 29 })).events)).toMatchObject(outside(29));
    expect(rejection((await withLevels(node, "0.1", "buy", { trail_bps: 5_001 })).events)).toMatchObject(outside(5_001));
    expect(rejection((await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -200) }, trail_bps: 29 })).events)).toMatchObject(outside(29));
    expect((await node.client.account(ME)).positions).toEqual({});
    await order(node, "0.1", "buy");
    expect(rejection((await setLevels(node, { trail_bps: 5_001 })).events)).toMatchObject({ client_id: 0, ...outside(5_001) });
    expect(types((await withLevels(node, "0.1", "buy", { trail_bps: 5_000 })).events)).toContain("position_levels_set");
  });

  it("is refused for a first stop closer to the closing price than the minimum distance, from the nearest distance accepted", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const reference = closingPrice(node.client.state, ME, 1, 100_000_000n) ?? 0n;
    const nearest = nearestTrail(true, mid(node), reference, 30) ?? 0;
    expect(nearest).toBeGreaterThan(30);
    expect(rejection((await setLevels(node, { trail_bps: nearest - 1 })).events)).toMatchObject({ client_id: 0, reason: { kind: "level_too_close", level: fixedToWire(trailStopAt(true, mid(node), nearest - 1)), min_distance_bps: 30, reference: fixedToWire(reference) } });
    expect(types((await setLevels(node, { trail_bps: nearest })).events)).toEqual(["position_levels_set"]);
  });

  it("is refused named together with a stop loss", async () => {
    const node = await funded(100_000);
    const both = { reason: { kind: "invalid_order", reason: "a stop loss and a trailing stop are not both named" } };
    expect(rejection((await withLevels(node, "0.1", "buy", { stop_loss: off(node, -200), trail_bps: 100 })).events)).toMatchObject(both);
    await order(node, "0.1", "buy");
    expect(rejection((await setLevels(node, { stop_loss: off(node, -200), trail_bps: 100 })).events)).toMatchObject({ client_id: 0, ...both });
  });

  it("follows the highest index of a long and never falls back, and the same distance named again keeps it", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    await setLevels(node, { trail_bps: 100 });
    const start = mid(node);
    const runtime = runtimeOf(node);
    runtime.mid = start + start / 50n; // 2% higher
    followTrails(node.client.state);
    expect(best(node)).toBe(start + start / 50n);
    runtime.mid = start + start / 100n; // back to 1% higher: the stop stays
    followTrails(node.client.state);
    expect(best(node)).toBe(start + start / 50n);
    const stop = fixedToWire(trailStopAt(true, start + start / 50n, 100));
    expect(await read(node)).toEqual({ trail_bps: 100, trailing_stop: stop });
    expect(types((await setLevels(node, { trail_bps: 100 })).events)).toEqual(["position_levels_set"]);
    expect(await read(node)).toEqual({ trail_bps: 100, trailing_stop: stop });
    // Another distance attaches afresh, at the index now.
    await setLevels(node, { trail_bps: 200 });
    expect(await read(node)).toEqual({ trail_bps: 200, trailing_stop: fixedToWire(trailStopAt(true, mid(node), 200)) });
  });

  it("follows the lowest index of a short, moving down", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "sell", { trail_bps: 100 });
    const start = mid(node);
    runtimeOf(node).mid = start - start / 50n;
    followTrails(node.client.state);
    expect(await read(node)).toEqual({ trail_bps: 100, trailing_stop: fixedToWire(trailStopAt(false, start - start / 50n, 100)) });
    runtimeOf(node).mid = start;
    followTrails(node.client.state);
    expect(best(node)).toBe(start - start / 50n);
  });

  it("moves no stop on a high or low made while its market is shut", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { trail_bps: 100 });
    const start = best(node);
    const runtime = runtimeOf(node);
    runtime.open = false;
    runtime.mid = runtime.mid * 2n;
    followTrails(node.client.state);
    expect(best(node)).toBe(start);
  });

  it("closes the position when its closing price reaches the stop, at that level as a stop loss does, and removes it", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { trail_bps: 100 });
    const stop = trailStopAt(true, mid(node), 100);
    runtimeOf(node).mid = stop - stop / 100n; // 1% under the stop, past any spread the move adds
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    expect(types(seen)).toEqual(expect.arrayContaining(["position_level_triggered", "fill", "position_levels_removed"]));
    expect(seen.find((e) => e.type === "position_level_triggered")).toMatchObject({ level: "stop_loss", price: fixedToWire(stop) });
    expect(seen.find((e) => e.type === "position_levels_removed")).toMatchObject({ trail_bps: 100, reason: "stop_loss" });
    const account = await node.client.account(ME);
    expect(account.positions).toEqual({});
    expect(account.levels).toBeUndefined();
    expect(best(node)).toBeUndefined();
  });

  it("is replaced by a stop loss price, and a stop loss price by a trailing stop, the one named removing the other", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { trail_bps: 100 });
    const stop = off(node, -200);
    expect((await setLevels(node, { stop_loss: stop })).events).toEqual([{ type: "position_levels_set", account: ME, market: 1, stop_loss: stop }]);
    expect(await read(node)).toEqual({ stop_loss: stop });
    expect(best(node)).toBeUndefined();
    await setLevels(node, { trail_bps: 100 });
    expect(await read(node)).toMatchObject({ trail_bps: 100 });
    // An add that names only a take profit keeps the position's trailing stop, and one that names a stop loss replaces it.
    await withLevels(node, "0.1", "buy", { take_profit: off(node, 300) });
    expect(await read(node)).toMatchObject({ take_profit: off(node, 300), trail_bps: 100 });
    await withLevels(node, "0.1", "buy", { stop_loss: off(node, -300) });
    expect(await read(node)).toEqual({ take_profit: off(node, 300), stop_loss: off(node, -300) });
  });

  it("waits with a working order, and attaches at the index when the order fills", async () => {
    const node = await funded(100_000);
    const trigger = mid(node) - mid(node) / 100n;
    const rested = await order(node, "0.1", "buy", { kind: { kind: "limit", price: fixedToWire(trigger) }, trail_bps: 100 });
    expect(types(rested.events)).toEqual(["order_accepted"]);
    expect(Object.values((await node.client.account(ME)).orders)[0]).toMatchObject({ trail_bps: 100 });
    runtimeOf(node).mid = trigger - trigger / 100n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    // It attaches at the index the order filled at, which is not the order's own price.
    const fill = seen.find((e) => e.type === "fill");
    const index = fill?.type === "fill" ? fixedFromWire(fill.index) : 0n;
    expect(index).not.toBe(trigger);
    expect(best(node)).toBe(index);
    expect(await read(node)).toEqual({ trail_bps: 100, trailing_stop: fixedToWire(trailStopAt(true, index, 100)) });
  });

  it("checks a working order's trailing distance against the market's limits when the order is placed", async () => {
    const node = await funded(100_000);
    const trigger = mid(node) - mid(node) / 100n;
    const resting = (bps: number) => order(node, "0.1", "buy", { kind: { kind: "limit", price: fixedToWire(trigger) }, trail_bps: bps });
    expect(rejection((await resting(5_001)).events)).toMatchObject({ reason: { kind: "trail_out_of_range" } });
    expect(types((await resting(30)).events)).toEqual(["order_accepted"]);
  });
});
