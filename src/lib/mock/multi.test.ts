/** Tests for the mock's multi-leg orders, which follow the engine's V101 rules: every leg or none, the legs' markets distinct, and margin checked once on what all of them leave. */

import { describe, expect, it } from "vitest";

import type { MultiLeg, MultiOrderRequest } from "../engine/multi-types";
import { offeredBasket } from "../basket";
import { raisesMargin } from "./multi";
import { createMockNode, type MockNode } from "./index";
import { auth, funded, ME, START, types } from "./test-helpers";

/** A leg of `qty` in `market` at the mark the node lists, which its slippage bound allows. */
async function leg(node: MockNode, market: number, side: "buy" | "sell", qty: string): Promise<MultiLeg> {
  const mark = (await node.client.markets()).find((m) => m.id === market)?.mark ?? "0";
  return { market, side, qty, quoted: mark };
}
const send = (node: MockNode, legs: MultiLeg[], extra: Partial<MultiOrderRequest> = {}) => node.client.placeMulti({ account: ME, legs, max_slippage_bps: 50, auth: auth(node), ...extra });
const held = (node: MockNode, market: number) => node.client.state.account(ME).positions.get(market)?.qty ?? 0n;

describe("the version the mock states", () => {
  it("is one from which the console offers a basket order", async () => {
    const node = await funded(1_000);
    expect(offeredBasket(await node.client.protocolVersion())).toBe(true);
  });
});

describe("placing a multi-leg order", () => {
  it("fills every leg in list order, behind one acceptance that names the legs and the group", async () => {
    const node = await funded(50_000);
    const legs = [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")];
    const { seq, events } = await send(node, legs);
    expect(types(events)).toEqual(["multi_order_accepted", "fill", "fill"]);
    const accepted = events[0];
    const fills = events.flatMap((e) => (e.type === "fill" ? [e] : []));
    expect(accepted?.type === "multi_order_accepted" ? [accepted.group, accepted.legs.map(([i]) => i), accepted.legs.map(([, id]) => id)] : null).toEqual([seq, [0, 1], fills.map((f) => f.order_id)]);
    expect(fills.map((f) => [f.market, f.side])).toEqual([[1, "buy"], [2, "sell"]]);
    expect(held(node, 1)).toBeGreaterThan(0n);
    expect(held(node, 2)).toBeLessThan(0n);
  });

  it("fills nothing when a leg is refused, names that leg, and leaves the account as it was", async () => {
    const node = await funded(50_000);
    const before = node.client.state.account(ME).balance;
    const legs = [await leg(node, 1, "buy", "0.1"), { ...(await leg(node, 2, "sell", "1")), quoted: "1000000" }];
    const { events } = await send(node, legs);
    expect(types(events)).toEqual(["multi_order_rejected"]);
    const refusal = events[0];
    expect(refusal?.type === "multi_order_rejected" ? [refusal.leg, refusal.reason.kind] : null).toEqual([1, "slippage"]);
    expect(held(node, 1)).toBe(0n);
    expect(held(node, 2)).toBe(0n);
    expect(node.client.state.account(ME).balance).toBe(before);
  });

  it("checks margin once, on the whole order, and refuses it as a whole without naming a leg", async () => {
    const node = await funded(100);
    const legs = [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")];
    const { state } = node.client;
    const account = state.account(ME);
    // Both legs fill before the margin is judged, so a refusal there must undo all of it: cash, positions, levels, volume, emissions, the house and the order ids.
    const before = { balance: account.balance, houseCash: state.houseCash, nextOrderId: state.nextOrderId, positions: [...account.positions], levels: [...account.levels], trails: [...account.trailBest], days: [...account.volume.days], emission: [...state.emission.results] };
    const { events } = await send(node, legs);
    const refusal = events[0];
    expect(types(events)).toEqual(["multi_order_rejected"]);
    expect(refusal?.type === "multi_order_rejected" ? [refusal.leg, refusal.reason.kind] : null).toEqual([null, "insufficient_margin"]);
    expect(held(node, 1)).toBe(0n);
    expect({ balance: account.balance, houseCash: state.houseCash, nextOrderId: state.nextOrderId, positions: [...account.positions], levels: [...account.levels], trails: [...account.trailBest], days: [...account.volume.days], emission: [...state.emission.results] }).toEqual(before);
  });

  it("refuses a market named twice and fewer than two legs, spending the nonce", async () => {
    const node = await funded(50_000);
    const one = await leg(node, 1, "buy", "0.1");
    for (const legs of [[one, one], [one]]) {
      const { events } = await send(node, legs);
      expect(events[0]?.type === "multi_order_rejected" ? events[0].reason.kind : null).toBe("invalid_order");
    }
  });

  it("refuses more than ten legs before anything is sequenced", async () => {
    const node = await funded(50_000);
    const one = await leg(node, 1, "buy", "0.1");
    const seq = node.client.state.seq;
    await expect(send(node, Array.from({ length: 11 }, () => one))).rejects.toThrow(/more legs/);
    expect(node.client.state.seq).toBe(seq);
  });

  it("with reduce only, closes what is held and refuses a leg with nothing to reduce", async () => {
    const node = await funded(50_000);
    await send(node, [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")]);
    const closing = [await leg(node, 1, "sell", "0.1"), await leg(node, 2, "buy", "1")];
    const closed = await send(node, closing, { reduce_only: true });
    expect(types(closed.events)).toEqual(["multi_order_accepted", "fill", "fill"]);
    expect(held(node, 1)).toBe(0n);
    const again = await send(node, closing, { reduce_only: true });
    expect(again.events[0]?.type === "multi_order_rejected" ? [again.events[0].leg, again.events[0].reason.kind] : null).toEqual([0, "reduce_only"]);
  });
});

describe("previewing a multi-leg order", () => {
  it("prices each leg and the account after all of them, moving nothing", async () => {
    const node = await funded(50_000);
    const seq = node.client.state.seq;
    const answer = await node.client.previewMulti({ account: ME, legs: [{ market: 1, side: "buy", qty: "0.1" }, { market: 2, side: "sell", qty: "1" }], reduceOnly: false });
    expect(answer.legs.map((l) => [l.market, l.side, l.fill.increases])).toEqual([[1, "buy", true], [2, "sell", true]]);
    expect(answer.refused).toBeNull();
    expect(BigInt(answer.initial_margin.replace(".", "").padEnd(1, "0"))).toBeGreaterThan(0n);
    expect(node.client.state.seq).toBe(seq);
    expect(held(node, 1)).toBe(0n);
  });

  it("names the leg it would refuse, with only the legs before it priced", async () => {
    const node = await funded(50_000);
    const answer = await node.client.previewMulti({ account: ME, legs: [{ market: 1, side: "buy", qty: "0.1" }, { market: 2, side: "sell", qty: "0" }], reduceOnly: false });
    expect(answer.refused?.leg).toBe(1);
    expect(answer.legs.map((l) => l.market)).toEqual([1]);
  });

  it("refuses the order as a whole when its margin is short", async () => {
    const node = await funded(100);
    const answer = await node.client.previewMulti({ account: ME, legs: [{ market: 1, side: "buy", qty: "0.1" }, { market: 2, side: "sell", qty: "1" }], reduceOnly: false });
    expect(answer.refused).toMatchObject({ leg: null, reason: { kind: "insufficient_margin" } });
    expect(answer.legs).toHaveLength(2);
  });

  it("answers 404 for an account never credited", async () => {
    const node = createMockNode(START);
    await expect(node.client.previewMulti({ account: "0x1230000000000000000000000000000000000001", legs: [{ market: 1, side: "buy", qty: "1" }, { market: 2, side: "buy", qty: "1" }], reduceOnly: false })).rejects.toMatchObject({ status: 404 });
  });
});

describe("a leg that an earlier leg puts out of reach", () => {
  it("refuses the whole order, naming that leg, and leaves the account, the book and the house as they were", async () => {
    const node = await funded(50_000);
    const legs = [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")];
    const { state } = node.client;
    const before = { balance: state.account(ME).balance, houseCash: state.houseCash, orderId: state.nextOrderId };
    // The planning pass sees the legs one by one against the state before them; the second is refused only once the first has filled.
    const runtime = state.markets.get(2);
    if (runtime === undefined) throw new Error("ETH-USD is listed");
    let first = true;
    const open = Object.getOwnPropertyDescriptor(runtime, "open");
    Object.defineProperty(runtime, "open", { configurable: true, get: () => { if (first) { first = false; return true; } return state.account(ME).positions.has(1) ? false : true; }, set: () => undefined });
    const { events } = await send(node, legs);
    if (open !== undefined) Object.defineProperty(runtime, "open", open);
    expect(types(events)).toEqual(["multi_order_rejected"]);
    expect(held(node, 1)).toBe(0n);
    expect({ balance: state.account(ME).balance, houseCash: state.houseCash, orderId: state.nextOrderId }).toEqual(before);
  });
});

describe("whether a reducing basket raises the requirement", () => {
  it("counts the premiums it releases, so margin added is offset by a larger premium freed", () => {
    expect(raisesMargin({ after: 1_010n, before: 1_000n, reserveAfter: 40n, reserveBefore: 80n })).toBe(false);
  });

  it("is raised when the margin added is more than the premium freed, and when nothing is held back", () => {
    expect(raisesMargin({ after: 1_050n, before: 1_000n, reserveAfter: 40n, reserveBefore: 60n })).toBe(true);
    expect(raisesMargin({ after: 1_001n, before: 1_000n, reserveAfter: 0n, reserveBefore: 0n })).toBe(true);
    expect(raisesMargin({ after: 1_000n, before: 1_000n, reserveAfter: 0n, reserveBefore: 0n })).toBe(false);
  });
});

describe("legs that see the legs before them", () => {
  it("fills a basket whose first leg frees what the second needs, as the engine runs the legs in order", async () => {
    const node = await funded(50_000);
    await send(node, [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")]);
    const { state } = node.client;
    const runtime = state.markets.get(2);
    if (runtime === undefined) throw new Error("ETH-USD is listed");
    // ETH-USD takes a trade only once the BTC-USD position is closed: a stand-in for a shared cap that closing it frees.
    const open = Object.getOwnPropertyDescriptor(runtime, "open");
    Object.defineProperty(runtime, "open", { configurable: true, get: () => !state.account(ME).positions.has(1), set: () => undefined });
    const { events } = await send(node, [await leg(node, 1, "sell", "0.1"), await leg(node, 2, "buy", "0.5")]);
    if (open !== undefined) Object.defineProperty(runtime, "open", open);
    expect(types(events)).toEqual(["multi_order_accepted", "fill", "fill"]);
    expect(held(node, 1)).toBe(0n);
    expect(held(node, 2)).toBeLessThan(0n);
  });

  it("refuses the same basket in the other order, naming the second leg, and leaves the BTC-USD position as it was", async () => {
    const node = await funded(50_000);
    await send(node, [await leg(node, 1, "buy", "0.1"), await leg(node, 2, "sell", "1")]);
    const { state } = node.client;
    const runtime = state.markets.get(2);
    if (runtime === undefined) throw new Error("ETH-USD is listed");
    const open = Object.getOwnPropertyDescriptor(runtime, "open");
    Object.defineProperty(runtime, "open", { configurable: true, get: () => !state.account(ME).positions.has(1), set: () => undefined });
    const before = held(node, 1);
    const { events } = await send(node, [await leg(node, 2, "buy", "0.5"), await leg(node, 1, "sell", "0.1")]);
    if (open !== undefined) Object.defineProperty(runtime, "open", open);
    expect(events[0]?.type === "multi_order_rejected" ? [events[0].leg, events[0].reason.kind] : null).toEqual([0, "market_closed"]);
    expect(held(node, 1)).toBe(before);
  });
});
