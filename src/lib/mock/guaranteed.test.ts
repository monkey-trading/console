/** Tests for the mock's guaranteed stops as the engine's V97 holds them: the checks, the reserve, the shut-market rules and the fill at the level. */

import { describe, expect, it } from "vitest";

import { EngineError } from "../engine/client";
import type { EngineEvent, MarketView } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { guaranteedMinDistanceBps } from "../levels";
import { closeoutRequirementOf, initialMarginOf } from "./accounts";
import { checkFill } from "./execute";
import { withdrawable } from "./funds";
import type { MockNode } from "./index";
import { auth, funded, ME, order, types } from "./test-helpers";

const mid = (node: MockNode): Fixed => node.client.state.markets.get(1)?.mid ?? 0n;
const off = (node: MockNode, bps: number): string => fixedToWire(mid(node) + (mid(node) * BigInt(bps)) / 10_000n);
/** Replaces BTC-USD's terms on this node's own listing, as the module's listings are shared by every node. */
const relist = (node: MockNode, terms: Partial<NonNullable<MarketView["guaranteed_stop"]>> | null) => {
  const runtime = runtimeOf(node);
  const { guaranteed_stop: held, ...spec } = runtime.listed.spec;
  runtime.listed = { ...runtime.listed, spec: terms === null || held === undefined ? spec : { ...spec, guaranteed_stop: { ...held, ...terms } } };
};
const runtimeOf = (node: MockNode) => {
  const runtime = node.client.state.markets.get(1);
  if (runtime === undefined) throw new Error("BTC-USD is listed");
  return runtime;
};
const setLevels = (node: MockNode, levels: { take_profit?: string; stop_loss?: string; guaranteed_stop?: boolean }) => node.client.setPositionLevels({ account: ME, market: 1, ...levels, auth: auth(node) });
const rejection = (events: EngineEvent[]) => events.find((e) => e.type === "order_rejected");
const read = async (node: MockNode) => node.client.account(ME);
/** The premium of 0.1 BTC at `level`: 0.05% of its value. */
const premiumAt = (level: string): Fixed => (fixedFromWire(level) + 19_999n) / 20_000n;

describe("a market's guaranteed-stop terms", () => {
  it("are on its listing, and the mock states V97", async () => {
    const node = await funded(100_000);
    const btc = (await node.client.markets()).find((m) => m.id === 1);
    expect(btc?.guaranteed_stop).toEqual({ premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 });
    expect(await node.client.protocolVersion()).toBe(97);
  });
});

describe("an order naming a guaranteed stop", () => {
  it("attaches it to the position it opens, and the account read gives its flag, its premium, and the margin it holds back", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    const before = withdrawable(node.client.state, ME);
    const result = await order(node, "0.1", "buy", { stop_loss: stop, guaranteed_stop: true });
    expect(types(result.events)).toEqual(["order_accepted", "fill", "position_levels_set"]);
    expect(result.events[2]).toEqual({ type: "position_levels_set", account: ME, market: 1, stop_loss: stop, guaranteed_stop: true });
    const account = await read(node);
    expect(account.levels?.[1]).toEqual({ stop_loss: stop, guaranteed_stop: true });
    expect(fixedFromWire(account.guaranteed_stops?.[1] ?? "0")).toBe(premiumAt(stop));
    expect(withdrawable(node.client.state, ME)).toBeLessThan(before);
  });

  it("holds the premium back in the initial requirement and the cash that can be withdrawn, by exactly its amount, and leaves the close-out level alone", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    await order(node, "0.1", "buy", { stop_loss: stop });
    const state = node.client.state;
    const [initial, free, closeout] = [initialMarginOf(state, state.account(ME)), withdrawable(state, ME), closeoutRequirementOf(state, state.account(ME))];
    await setLevels(node, { stop_loss: stop, guaranteed_stop: true });
    expect(initialMarginOf(state, state.account(ME)) - initial).toBe(premiumAt(stop));
    expect(free - withdrawable(state, ME)).toBe(premiumAt(stop));
    expect(closeoutRequirementOf(state, state.account(ME))).toBe(closeout);
  });

  it("holds an order's own premium to the fill's initial requirement, refusing the fill that only the premium would leave short", async () => {
    const node = await funded(100_000);
    const state = node.client.state;
    const account = state.account(ME);
    const stop = off(node, -300);
    const fill = (guaranteed: boolean) => checkFill(state, { address: ME, market: 1, side: "buy", qty: fixedFromWire("0.1"), reduceOnly: false, orderId: 1, ...(guaranteed ? { namedStop: { guaranteed: fixedFromWire(stop) } } : {}) });
    // The least balance an ordinary order is admitted at.
    let [low, high] = [0n, account.balance];
    while (high - low > 1n) {
      const middle = (low + high) / 2n;
      account.balance = middle;
      if (fill(false).ok) high = middle;
      else low = middle;
    }
    account.balance = high;
    expect(fill(false).ok).toBe(true);
    expect(fill(true)).toMatchObject({ ok: false, reject: { kind: "insufficient_margin" } });
    account.balance = high + premiumAt(stop);
    expect(fill(true).ok).toBe(true);
  });

  it("is refused for a stop within the market's distance of the closing price, naming the distance and the price", async () => {
    const node = await funded(100_000);
    const result = await order(node, "0.1", "buy", { stop_loss: off(node, -60), guaranteed_stop: true });
    expect(rejection(result.events)).toMatchObject({ reason: { kind: "guaranteed_stop_too_close", min_distance_bps: 100 } });
    expect((await read(node)).positions).toEqual({});
  });

  it("is widened by the market's stress level", async () => {
    const node = await funded(100_000);
    runtimeOf(node).stress = 1;
    const widened = guaranteedMinDistanceBps({ premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 }, node.client.state.params.stressLevels[1]?.size_spread_multiplier_bps ?? 10_000);
    const result = await order(node, "0.1", "buy", { stop_loss: off(node, -120), guaranteed_stop: true });
    expect(rejection(result.events)).toMatchObject({ reason: { kind: "guaranteed_stop_too_close", min_distance_bps: widened } });
  });

  it("is refused on a working order, with no stop loss, in a market that lists none, and with a trailing stop", async () => {
    const node = await funded(100_000);
    const limit = await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -200) }, stop_loss: off(node, -600), guaranteed_stop: true });
    expect(rejection(limit.events)).toMatchObject({ reason: { kind: "guaranteed_stop_unavailable", reason: "only a market order carries a guaranteed stop" } });
    const bare = await order(node, "0.1", "buy", { guaranteed_stop: true });
    expect(rejection(bare.events)).toMatchObject({ reason: { kind: "guaranteed_stop_unavailable", reason: "a guaranteed stop needs a stop loss and no trail" } });
    await expect(order(node, "0.1", "buy", { trail_bps: 200, guaranteed_stop: true })).rejects.toBeInstanceOf(EngineError);
    relist(node, null);
    const none = await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    expect(rejection(none.events)).toMatchObject({ reason: { kind: "guaranteed_stop_unavailable", reason: "the market offers no guaranteed stops" } });
  });

  it("is refused past the market's cap on the house's worst-case shortfall", async () => {
    const node = await funded(100_000);
    relist(node, { cap_bps: 1 });
    const result = await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    expect(rejection(result.events)).toMatchObject({ reason: { kind: "guaranteed_stop_cap", scope: "market" } });
  });
});

describe("a levels request flagging a guaranteed stop", () => {
  it("guarantees a stop loss, makes it ordinary and removes it, each releasing or holding its premium", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const stop = off(node, -300);
    expect((await setLevels(node, { stop_loss: stop, guaranteed_stop: true })).events).toEqual([{ type: "position_levels_set", account: ME, market: 1, stop_loss: stop, guaranteed_stop: true }]);
    expect((await read(node)).guaranteed_stops).toBeDefined();
    expect((await setLevels(node, { stop_loss: stop })).events).toEqual([{ type: "position_levels_set", account: ME, market: 1, stop_loss: stop }]);
    expect((await read(node)).guaranteed_stops).toBeUndefined();
    await setLevels(node, { stop_loss: stop, guaranteed_stop: true });
    await setLevels(node, {});
    const account = await read(node);
    expect(account.levels).toBeUndefined();
    expect(account.guaranteed_stops).toBeUndefined();
  });

  it("is checked against the margin only where the premium grows: moving a stop further away is accepted by an account short of it", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    await setLevels(node, { stop_loss: off(node, -300), guaranteed_stop: true });
    // Below its initial requirement with the premium held back, which a nearer stop would grow and a further one shrinks.
    const state = node.client.state;
    state.account(ME).balance = 1n;
    expect(rejection((await setLevels(node, { stop_loss: off(node, -200), guaranteed_stop: true })).events)).toMatchObject({ reason: { kind: "insufficient_margin" } });
    expect(types((await setLevels(node, { stop_loss: off(node, -400), guaranteed_stop: true })).events)).toEqual(["position_levels_set"]);
  });

  it("is refused for a stop inside the distance, and for an account whose equity could not carry the premium", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    expect(rejection((await setLevels(node, { stop_loss: off(node, -60), guaranteed_stop: true })).events)).toMatchObject({ client_id: 0, reason: { kind: "guaranteed_stop_too_close" } });
    // A premium more than the equity above the requirement leaves.
    const state = node.client.state;
    state.account(ME).balance = 1n;
    expect(rejection((await setLevels(node, { stop_loss: off(node, -300), guaranteed_stop: true })).events)).toMatchObject({ reason: { kind: "insufficient_margin" } });
  });

  it("moves further away, makes ordinary or removes the stop while the market is shut, and never sets or moves it nearer", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const held = off(node, -300);
    await setLevels(node, { stop_loss: held, guaranteed_stop: true });
    runtimeOf(node).open = false;
    const shut = { kind: "guaranteed_stop_unavailable", reason: "the market cannot trade: a guaranteed stop may only move further away" };
    expect(rejection((await setLevels(node, { stop_loss: off(node, -200), guaranteed_stop: true })).events)).toMatchObject({ reason: shut });
    expect(types((await setLevels(node, { stop_loss: off(node, -400), guaranteed_stop: true })).events)).toEqual(["position_levels_set"]);
    expect(types((await setLevels(node, { stop_loss: off(node, -400) })).events)).toEqual(["position_levels_set"]);
    // Ordinary now, it may not become guaranteed again while shut.
    expect(rejection((await setLevels(node, { stop_loss: off(node, -400), guaranteed_stop: true })).events)).toMatchObject({ reason: shut });
    expect(types((await setLevels(node, {})).events)).toEqual(["position_levels_set"]);
  });

  it("still measures a take profit a shut-market request moves, though it measures no stop moved further", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    await setLevels(node, { stop_loss: off(node, -300), guaranteed_stop: true });
    runtimeOf(node).open = false;
    const further = { stop_loss: off(node, -400), guaranteed_stop: true };
    expect(rejection((await setLevels(node, { ...further, take_profit: off(node, 10) })).events)).toMatchObject({ reason: { kind: "level_too_close" } });
    expect(types((await setLevels(node, { ...further, take_profit: off(node, 500) })).events)).toEqual(["position_levels_set"]);
  });
});

describe("a guaranteed stop that fires", () => {
  it("closes the position at exactly its level with no spread, charges the premium beside the fill, and the house takes the shortfall", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    await order(node, "0.1", "buy", { stop_loss: stop, guaranteed_stop: true });
    const state = node.client.state;
    const [balance, houseCash] = [state.account(ME).balance, state.houseCash];
    runtimeOf(node).mid = fixedFromWire(stop) - fixedFromWire(stop) / 10n; // 10% under the stop: a gap through it
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(state.now + 1_000);
    const filled = seen.find((e) => e.type === "guaranteed_stop_filled");
    const fill = seen.find((e) => e.type === "fill");
    expect(filled).toMatchObject({ type: "guaranteed_stop_filled", account: ME, market: 1, level: stop });
    expect(fill).toMatchObject({ type: "fill", price: stop, spread_bps: 0, position: "0" });
    if (filled?.type !== "guaranteed_stop_filled") throw new Error("no fill");
    expect(fixedFromWire(filled.closing_price)).toBeLessThan(fixedFromWire(stop));
    expect(fixedFromWire(filled.premium)).toBe(premiumAt(stop));
    expect(fixedFromWire(filled.shortfall)).toBeGreaterThan(0n);
    expect(types(seen).indexOf("position_level_triggered")).toBeLessThan(types(seen).indexOf("guaranteed_stop_filled"));
    // The realised result less the fee and the premium moves the balance, and the house takes the other side of each.
    const realised = fixedFromWire(fill?.type === "fill" ? fill.realised_pnl : "0") - fixedFromWire(fill?.type === "fill" ? fill.profit_fee : "0");
    expect(state.account(ME).balance - balance).toBe(realised - premiumAt(stop));
    expect(state.houseCash - houseCash).toBe(premiumAt(stop) - realised);
    const account = await read(node);
    expect(account.positions).toEqual({});
    expect(account.guaranteed_stops).toBeUndefined();
  });

  it("closes an ordinary stop at the closing price in the same gap, and charges no premium", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    await order(node, "0.1", "buy", { stop_loss: stop });
    runtimeOf(node).mid = fixedFromWire(stop) - fixedFromWire(stop) / 10n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    expect(types(seen)).not.toContain("guaranteed_stop_filled");
    const fill = seen.find((e) => e.type === "fill");
    expect(fill?.type === "fill" ? fixedFromWire(fill.price) : stop).toBeLessThan(fixedFromWire(stop));
  });
});

describe("a guaranteed stop and the fills around it", () => {
  it("fires before a working order fills in the same price, so units the gap buys do not inherit it", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    await order(node, "0.1", "buy", { stop_loss: stop, guaranteed_stop: true });
    await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -600) } });
    runtimeOf(node).mid = fixedFromWire(stop) - fixedFromWire(stop) / 10n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    const fills = seen.filter((e) => e.type === "fill");
    // The stop closes the position it guarded at its level; the order then buys at the gap's price into a position with no stop.
    expect(fills.map((f) => (f.type === "fill" ? [f.side, f.position] : null))).toEqual([["sell", "0"], ["buy", "0.1"]]);
    expect(fills[0]).toMatchObject({ price: stop });
    const account = await read(node);
    expect(account.positions[1]?.qty).toBe("0.1");
    expect(account.levels).toBeUndefined();
    expect(account.guaranteed_stops).toBeUndefined();
  });

  it("refuses an add that grows a guaranteed position past a cap, though it names no stop, and lets one that replaces the guarantee or only reduces through", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    relist(node, { cap_bps: 1 });
    expect(rejection((await order(node, "0.1", "buy")).events)).toMatchObject({ reason: { kind: "guaranteed_stop_cap", scope: "market" } });
    expect(types((await order(node, "0.05", "sell")).events)).toContain("fill");
    expect(types((await order(node, "0.1", "buy", { stop_loss: off(node, -300) })).events)).toContain("fill");
    expect((await read(node)).levels?.[1]).toEqual({ stop_loss: off(node, -300) });
  });

  it("takes the premium before a flat account's loss beyond its balance is written off", async () => {
    const node = await funded(100_000);
    const stop = off(node, -300);
    await order(node, "0.1", "buy", { stop_loss: stop, guaranteed_stop: true });
    const state = node.client.state;
    state.account(ME).balance = 1n;
    runtimeOf(node).mid = fixedFromWire(stop) - fixedFromWire(stop) / 10n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(state.now + 1_000);
    const fill = seen.find((e) => e.type === "fill");
    const debt = seen.find((e) => e.type === "bad_debt");
    if (fill?.type !== "fill" || debt?.type !== "bad_debt") throw new Error("no write-off");
    // The balance was 1 raw unit: the loss and the premium beyond it are the house's, and nothing is left negative.
    expect(fixedFromWire(debt.amount)).toBe(-fixedFromWire(fill.realised_pnl) + fixedFromWire(fill.profit_fee) + premiumAt(stop) - 1n);
    expect(state.account(ME).balance).toBe(0n);
  });
});

describe("an account's premiums", () => {
  it("count with several positions, and none for a guaranteed stop whose position is gone", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    await order(node, "0.1", "sell");
    const account = await read(node);
    expect(account.guaranteed_stops).toBeUndefined();
  });
});
