/** Tests for a simulated knock-out add's held level against the engine's upper bounds, which it checks before the minimum distance (V103, `check_knock_out_add`). */

import { describe, expect, it } from "vitest";

import type { EngineEvent, OrderRequest } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import type { MockNode } from "./index";
import { closingPrice } from "./levels";
import { KNOCK_OUT_FIRST } from "./markets";
import { auth, funded, ME } from "./test-helpers";

const BULL = KNOCK_OUT_FIRST;
const BEAR = KNOCK_OUT_FIRST + 1;
const mid = (node: MockNode): Fixed => node.client.state.markets.get(1)?.mid ?? 0n;
const off = (node: MockNode, bps: number): string => fixedToWire(mid(node) + (mid(node) * BigInt(bps)) / 10_000n);
const buy = async (node: MockNode, market: number, qty: string, level: string, extra: Partial<OrderRequest> = {}) => {
  const mark = (await node.client.markets()).find((m) => m.id === market)?.mark ?? "0";
  return node.client.placeOrder({ account: ME, client_id: 1, market, side: "buy", qty, kind: { kind: "market", quoted: mark, max_slippage_bps: 50 }, auth: auth(node), stop_loss: level, guaranteed_stop: true, ...extra });
};
const reason = (events: EngineEvent[]) => {
  const refusal = events.find((e) => e.type === "order_rejected");
  return refusal?.type === "order_rejected" ? refusal.reason : null;
};

describe("an add's held level against the upper bounds", () => {
  const moveTo = (node: MockNode, price: Fixed) => {
    const runtime = node.client.state.markets.get(BULL);
    const bear = node.client.state.markets.get(BEAR);
    const under = node.client.state.markets.get(1);
    if (runtime === undefined || bear === undefined || under === undefined) throw new Error("listed");
    under.mid = price;
    runtime.mid = price;
    bear.mid = price;
  };
  const tooFar = { kind: "guaranteed_stop_too_far", max_distance_bps: 1_000 };

  it("refuses an add whose level has come to lie beyond the maximum distance, in the order and its preview", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    // The price has risen a fifth: the level now lies about a sixth below it, past the 10% the market allows.
    moveTo(node, (fixedFromWire(level) * 10_000n) / 8_000n * 12n / 10n);
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toMatchObject(tooFar);
    expect((await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level })).refused).toMatchObject(tooFar);
  });

  it("refuses a bear's add whose level now lies above twice the price", async () => {
    const node = await funded(100_000);
    const level = off(node, 800);
    await buy(node, BEAR, "0.1", level);
    // Where the market names no maximum distance, twice the price is what bounds a bear's level.
    const listing = node.client.state.markets.get(BEAR);
    if (listing === undefined) throw new Error("listed");
    listing.listed = { ...listing.listed, spec: { ...listing.listed.spec, guaranteed_stop: { ...(listing.listed.spec.guaranteed_stop ?? { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 }), max_distance_bps: undefined } } };
    moveTo(node, (fixedFromWire(level) * 4n) / 10n);
    const twice = { kind: "knock_out_unavailable", reason: "a knock-out's margin is at most its notional: the level lies within twice the price" };
    expect(reason((await buy(node, BEAR, "0.1", level)).events)).toEqual(twice);
    expect((await node.client.preview({ account: ME, market: BEAR, side: "buy", qty: "0.1", reduceOnly: false, level })).refused).toEqual(twice);
  });

  it("accepts an add at a level that still meets both", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toBeNull();
  });
});

describe("an add's upper bounds are measured from the closing price", () => {
  it("accepts a level the closing price puts at the maximum though the mid puts it past, in the order and its preview", async () => {
    const node = await funded(100_000);
    const closing = closingPrice(node.client.state, ME, BULL, fixedFromWire("0.2")) ?? 0n;
    // 10% below the price the position closes at, rounded up: at the maximum from the closing price, and past it from the mid, which lies above.
    const level = fixedToWire((closing * 9n + 9n) / 10n + 1n);
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toBeNull();
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toBeNull();
    expect((await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level })).refused).toBeNull();
  });

  it("gives the order's other refusals first: a halted market is closed, whatever has happened to the held level", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    const runtime = node.client.state.markets.get(BULL);
    if (runtime === undefined) throw new Error("listed");
    runtime.mid = (fixedFromWire(level) * 20_000n) / 8_000n;
    runtime.halted = true;
    const refused = reason((await buy(node, BULL, "0.1", level)).events);
    expect(refused?.kind).toBe("market_closed");
    expect((await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level })).refused?.kind).toBe("market_closed");
  });
});
