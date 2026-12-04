/** Tests for the mock's knock-out markets, which follow the engine's V103 rules: a buy names a level that is a guaranteed stop, a sell only reduces, the trader sees a buy and a positive position, and a bear is held as a short. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, OrderRequest, Side } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { closingPrice } from "./levels";
import { KNOCK_OUT_FIRST } from "./markets";
import type { MockNode } from "./index";
import { auth, funded, ME } from "./test-helpers";

const BULL = KNOCK_OUT_FIRST;
const BEAR = KNOCK_OUT_FIRST + 1;
const mid = (node: MockNode): Fixed => node.client.state.markets.get(1)?.mid ?? 0n;
/** A price `bps` of the mid away from it, as a wire decimal. */
const off = (node: MockNode, bps: number): string => fixedToWire(mid(node) + (mid(node) * BigInt(bps)) / 10_000n);

/** A market order in `market` at the mark the node lists, with the levels named. */
async function trade(node: MockNode, market: number, side: Side, qty: string, extra: Partial<OrderRequest> = {}) {
  const mark = (await node.client.markets()).find((m) => m.id === market)?.mark ?? "0";
  return node.client.placeOrder({ account: ME, client_id: 1, market, side, qty, kind: { kind: "market", quoted: mark, max_slippage_bps: 50 }, auth: auth(node), ...extra });
}
const buy = (node: MockNode, market: number, qty: string, level: string, extra: Partial<OrderRequest> = {}) => trade(node, market, "buy", qty, { stop_loss: level, guaranteed_stop: true, ...extra });
const reason = (events: EngineEvent[]) => {
  const refusal = events.find((e) => e.type === "order_rejected");
  return refusal?.type === "order_rejected" ? refusal.reason : null;
};
const read = async (node: MockNode) => node.client.account(ME);

describe("the knock-out markets", () => {
  it("are listed with their direction and underlying, priced by the underlying's index", async () => {
    const node = await funded(100_000);
    const markets = await node.client.markets();
    const bull = markets.find((m) => m.id === BULL) as (typeof markets)[number] & { knock_out?: unknown };
    expect(bull.symbol).toBe("BTC-USD-BULL");
    expect(bull.knock_out).toEqual({ direction: "bull", underlying: 1 });
    expect(await node.client.protocolVersion()).toBeGreaterThanOrEqual(103);
    node.client.tick(node.client.state.now + 5_000);
    expect(node.client.state.markets.get(BULL)?.mid).toBe(mid(node));
  });
});

describe("buying a knock-out", () => {
  it("opens a bull at its level, which is the position's guaranteed stop, and the read shows the level, its premium and its margin", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    const { events } = await buy(node, BULL, "0.1", level);
    expect(events.map((e) => e.type)).toContain("fill");
    const account = await read(node);
    expect(account.positions[String(BULL)]?.qty).toBe("0.1");
    expect(account.levels?.[String(BULL)]).toMatchObject({ stop_loss: level, guaranteed_stop: true });
    const standing = account.knock_outs?.[String(BULL)];
    expect(standing?.level).toBe(level);
    // The most it can lose: the units times the distance from the entry to the level.
    const entry = fixedFromWire(account.positions[String(BULL)]?.entry ?? "0");
    expect(fixedFromWire(standing?.margin ?? "0")).toBeGreaterThan((entry - fixedFromWire(level)) / 10n - 10n ** 6n);
    expect(fixedFromWire(standing?.premium ?? "0")).toBeGreaterThan(0n);
  });

  it("opens a bear as the trader sees it: a buy, and a positive position, held as a short with its level above the price", async () => {
    const node = await funded(100_000);
    const { events } = await buy(node, BEAR, "0.1", off(node, 800));
    const fill = events.find((e) => e.type === "fill");
    expect(fill?.type === "fill" ? [fill.side, fill.position] : null).toEqual(["buy", "0.1"]);
    expect((await read(node)).positions[String(BEAR)]?.qty).toBe("0.1");
    expect(node.client.state.account(ME).positions.get(BEAR)?.qty).toBeLessThan(0n);
  });

  it("is refused without a level, or with a level that is not a guaranteed stop, saying why", async () => {
    const node = await funded(100_000);
    expect(reason((await trade(node, BULL, "buy", "0.1")).events)).toEqual({ kind: "knock_out_unavailable", reason: "a buy names the knock-out's level as its guaranteed stop" });
    expect(reason((await trade(node, BULL, "buy", "0.1", { stop_loss: off(node, -800) })).events)?.kind).toBe("knock_out_unavailable");
  });

  it("is refused inside the tier's margin floor, naming the tier, and for a bear beyond twice the price", async () => {
    const node = await funded(100_000);
    // Tier 0 holds a knock-out's level at least 5% from the price it opens at.
    expect(reason((await buy(node, BULL, "0.1", off(node, -300))).events)).toEqual({ kind: "knock_out_unavailable", reason: "tier 0 holds a knock-out's level at least 500 bps from the price it opens at" });
    expect(reason((await buy(node, BEAR, "0.1", off(node, 30_000))).events)?.kind).toBeDefined();
  });

  it("is refused beyond the guaranteed stop's maximum distance, as a guaranteed stop is", async () => {
    const node = await funded(100_000);
    expect(reason((await buy(node, BULL, "0.1", off(node, -2_000))).events)).toMatchObject({ kind: "guaranteed_stop_too_far", max_distance_bps: 1_000 });
  });

  it("takes only market orders, and a take profit named with the order", async () => {
    const node = await funded(100_000);
    const limit = await node.client.placeOrder({ account: ME, client_id: 2, market: BULL, side: "buy", qty: "0.1", kind: { kind: "limit", price: off(node, -100) }, stop_loss: off(node, -800), guaranteed_stop: true, auth: auth(node) });
    expect(reason(limit.events)).toEqual({ kind: "knock_out_unavailable", reason: "a knock-out market takes market orders only" });
    await buy(node, BULL, "0.1", off(node, -800), { take_profit: off(node, 500) });
    expect((await read(node)).levels?.[String(BULL)]?.take_profit).toBeDefined();
  });

  it("adds only at the level held", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    expect(reason((await buy(node, BULL, "0.1", off(node, -900))).events)).toEqual({ kind: "knock_out_unavailable", reason: "an add names the level the position holds" });
    await buy(node, BULL, "0.1", level);
    expect((await read(node)).positions[String(BULL)]?.qty).toBe("0.2");
  });
});

describe("selling a knock-out", () => {
  it("only reduces: a sell closes at most the position, names no level and needs one to reduce", async () => {
    const node = await funded(100_000);
    expect(reason((await trade(node, BULL, "sell", "0.1")).events)).toEqual({ kind: "knock_out_unavailable", reason: "a sell only reduces a knock-out and there is no position" });
    await buy(node, BULL, "0.2", off(node, -800));
    expect(reason((await trade(node, BULL, "sell", "0.1", { stop_loss: off(node, -800) })).events)?.kind).toBe("knock_out_unavailable");
    await trade(node, BULL, "sell", "0.5");
    expect((await read(node)).positions[String(BULL)]).toBeUndefined();
    expect((await read(node)).knock_outs).toBeUndefined();
  });

  it("closes a bear as a sell, in the trader's view, whatever it is held as", async () => {
    const node = await funded(100_000);
    await buy(node, BEAR, "0.2", off(node, 800));
    const { events } = await trade(node, BEAR, "sell", "0.1");
    const fill = events.find((e) => e.type === "fill");
    expect(fill?.type === "fill" ? [fill.side, fill.position] : null).toEqual(["sell", "0.1"]);
    expect((await read(node)).positions[String(BEAR)]?.qty).toBe("0.1");
  });
});

describe("the level of a knock-out", () => {
  it("is not moved by a levels request: it names a take profit, and no stop loss", async () => {
    const node = await funded(100_000);
    await buy(node, BULL, "0.1", off(node, -800));
    const stop = await node.client.setPositionLevels({ account: ME, market: BULL, stop_loss: off(node, -700), auth: auth(node) });
    expect(reason(stop.events)?.kind).toBe("knock_out_unavailable");
    const profit = await node.client.setPositionLevels({ account: ME, market: BULL, take_profit: off(node, 600), auth: auth(node) });
    expect(profit.events.map((e) => e.type)).toEqual(["position_levels_set"]);
    expect((await read(node)).levels?.[String(BULL)]).toMatchObject({ guaranteed_stop: true });
  });
});

describe("previewing a knock-out", () => {
  it("gives a buy's premium and margin at its level, without moving anything", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    const answer = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level });
    expect(answer.refused).toBeNull();
    expect(answer.knock_out?.level).toBe(level);
    expect(fixedFromWire(answer.knock_out?.margin ?? "0")).toBeGreaterThan(0n);
    expect(fixedFromWire(answer.knock_out?.premium ?? "0")).toBeGreaterThan(0n);
    expect((await read(node)).positions[String(BULL)]).toBeUndefined();
  });

  it("says the refusal an order would meet, inside the tier's floor, and a buy with no level", async () => {
    const node = await funded(100_000);
    const near = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level: off(node, -300) });
    expect(near.refused).toMatchObject({ kind: "knock_out_unavailable" });
    const none = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false });
    expect(none.refused).toMatchObject({ kind: "knock_out_unavailable" });
  });

  it("shows a sell as the trader's, for a bear too", async () => {
    const node = await funded(100_000);
    await buy(node, BEAR, "0.2", off(node, 800));
    const answer = await node.client.preview({ account: ME, market: BEAR, side: "sell", qty: "0.1", reduceOnly: true });
    expect([answer.side, answer.refused, answer.fill?.increases]).toEqual(["sell", null, false]);
  });
});

describe("the margin a knock-out holds back", () => {
  it("is the most it can lose, its premium and its own band of 1 bp of its notional, with no tier floor", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    const before = await read(node);
    const asked = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level });
    await buy(node, BULL, "0.1", level);
    const account = await read(node);
    const standing = account.knock_outs?.[String(BULL)];
    const notional = (fixedFromWire("0.1") * mid(node) + 10n ** 9n - 1n) / 10n ** 9n;
    const band = (notional + 9_999n) / 10_000n;
    const held = fixedFromWire(standing?.margin ?? "0") + fixedFromWire(standing?.premium ?? "0") + band;
    // Whatever the tier's floor, a knock-out charges its band alone beside what it holds back.
    expect(fixedFromWire(account.initial_margin ?? "0") - fixedFromWire(before.initial_margin ?? "0")).toBe(held);
    // The preview's figure for the account after the order is the one the node then requires.
    expect(fixedFromWire(asked.initial_margin)).toBe(fixedFromWire(account.initial_margin ?? "0"));
  });

  it("leaves the margin to the loss and premium when sold, and frees it all when the position closes", async () => {
    const node = await funded(100_000);
    const before = fixedFromWire((await read(node)).initial_margin ?? "0");
    await buy(node, BULL, "0.2", off(node, -800));
    await trade(node, BULL, "sell", "0.2");
    expect(fixedFromWire((await read(node)).initial_margin ?? "0")).toBe(before);
  });
});

describe("the checks of a knock-out order", () => {
  it("refuses a buy the account cannot hold back the loss, premium and band for, in the preview as in the order", async () => {
    const node = await funded(100);
    const level = off(node, -800);
    const asked = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level });
    expect(asked.refused).toMatchObject({ kind: "insufficient_margin" });
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toMatchObject({ kind: "insufficient_margin" });
  });

  it("holds an add to the distance a new level needs from the price it fills at, as the order does in the preview", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    // The market has fallen towards the level: it now lies inside the tier's 5%.
    const runtime = node.client.state.markets.get(BULL);
    const under = node.client.state.markets.get(1);
    if (runtime === undefined || under === undefined) throw new Error("listed");
    under.mid = (fixedFromWire(level) * 10_300n) / 10_000n;
    runtime.mid = under.mid;
    const refusal = { kind: "knock_out_unavailable", reason: "an add needs the held level as far from the price as a new level, so close first" };
    expect(reason((await buy(node, BULL, "0.1", level)).events)).toEqual(refusal);
    expect((await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level })).refused).toEqual(refusal);
  });

  it("previews an add's premium at the rate recorded with the level, as the position then shows it", async () => {
    const node = await funded(100_000);
    const level = off(node, -800);
    await buy(node, BULL, "0.1", level);
    const answer = await node.client.preview({ account: ME, market: BULL, side: "buy", qty: "0.1", reduceOnly: false, level });
    await buy(node, BULL, "0.1", level);
    expect(answer.knock_out?.premium).toBe((await read(node)).knock_outs?.[String(BULL)]?.premium);
  });
});

describe("a basket", () => {
  it("takes no knock-out leg, as the engine takes single market orders only there: the preview and the order refuse it and nothing moves", async () => {
    const node = await funded(100_000);
    const mark = (await node.client.markets()).find((m) => m.id === BULL)?.mark ?? "0";
    const legs = [{ market: BULL, side: "buy" as const, qty: "0.1", quoted: mark }, { market: 2, side: "sell" as const, qty: "1", quoted: "1000000" }];
    const answer = await node.client.previewMulti({ account: ME, legs: legs.map(({ market, side, qty }) => ({ market, side, qty })), reduceOnly: false });
    expect(answer.refused?.reason).toMatchObject({ kind: "knock_out_unavailable" });
    const sent = await node.client.placeMulti({ account: ME, legs, max_slippage_bps: 50, auth: auth(node) });
    expect(sent.events[0]).toMatchObject({ type: "multi_order_rejected", reason: { kind: "knock_out_unavailable" } });
    expect((await read(node)).positions[String(BULL)]).toBeUndefined();
  });
});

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
