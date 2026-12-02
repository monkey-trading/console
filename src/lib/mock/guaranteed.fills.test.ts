/** Tests for the fills around a mock guaranteed stop: its place among working orders, the caps and the premiums an account holds. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, MarketView } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { checkFill } from "./execute";
import { reserveOf } from "./guaranteed";
import { triggerResting } from "./orders";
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
const rejection = (events: EngineEvent[]) => events.find((e) => e.type === "order_rejected");
const read = async (node: MockNode) => node.client.account(ME);
/** The premium of 0.1 BTC at `level`: 0.05% of its value. */
const premiumAt = (level: string): Fixed => (fixedFromWire(level) + 19_999n) / 20_000n;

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

  it("fires only a guaranteed stop loss ahead of working orders: a take profit waits its turn, so the limit reduces the position first", async () => {
    const node = await funded(100_000);
    await order(node, "0.2", "buy", { stop_loss: off(node, -300), take_profit: off(node, 300), guaranteed_stop: true });
    await order(node, "0.1", "sell", { kind: { kind: "limit", price: off(node, 250) } });
    runtimeOf(node).mid = runtimeOf(node).mid + (runtimeOf(node).mid * 400n) / 10_000n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    const fills = seen.filter((e) => e.type === "fill").map((f) => (f.type === "fill" ? [f.side, f.position] : null));
    // The limit sells 0.1 first, and the take profit then closes the 0.1 left, so the account ends flat.
    expect(fills).toEqual([["sell", "0.1"], ["sell", "0"]]);
    expect((await read(node)).positions).toEqual({});
  });

  it("lets a triggered working order that names an ordinary stop replace the guarantee it would otherwise keep, in the fill's reserve and caps", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    relist(node, { cap_bps: 1 });
    // The order that keeps the guarantee is first in line, so it meets the cap while the guarantee is still held.
    await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -100) } });
    await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -100) }, stop_loss: off(node, -300) });
    runtimeOf(node).mid = runtimeOf(node).mid - (runtimeOf(node).mid * 200n) / 10_000n;
    const seen: EngineEvent[] = [];
    node.client.subscribe((m) => seen.push(...m.events));
    node.client.tick(node.client.state.now + 1_000);
    // The order naming a stop fills; the one that keeps the guarantee over the larger position meets the cap and is cancelled.
    expect(seen.filter((e) => e.type === "fill")).toHaveLength(1);
    expect(seen.filter((e) => e.type === "order_cancelled")).toHaveLength(1);
  });

  it.each([["an ordinary stop", "ordinary"], ["a trailing stop", "trail"]] as const)("releases the guarantee's premium from a triggered order's reserve when the order names %s, which equity between the two requirements can carry", async (_, kind) => {
    const node = await funded(100_000);
    const state = node.client.state;
    const account = state.account(ME);
    await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    // The order that keeps the guarantee is first in line; the one naming a stop replaces it.
    await order(node, "0.1", "buy", { kind: { kind: "limit", price: off(node, -100) } });
    const replacing = { kind: { kind: "limit" as const, price: off(node, -100) }, ...(kind === "ordinary" ? { stop_loss: off(node, -300) } : { trail_bps: 200 }) };
    await order(node, "0.1", "buy", replacing);
    runtimeOf(node).mid = runtimeOf(node).mid - (runtimeOf(node).mid * 200n) / 10_000n;
    const fill = (replaces: boolean) => checkFill(state, { address: ME, market: 1, side: "buy", qty: fixedFromWire("0.1"), reduceOnly: false, orderId: 1, ...(replaces ? { namedStop: { guaranteed: null } } : {}) });
    const least = (replaces: boolean): Fixed => {
      let [low, high] = [0n, 1_000_000n * 1_000_000_000n];
      while (high - low > 1n) {
        const middle = (low + high) / 2n;
        account.balance = middle;
        if (fill(replaces).ok) high = middle;
        else low = middle;
      }
      return high;
    };
    const [withRelease, withKeep] = [least(true), least(false)];
    // Keeping the guarantee over the larger position holds back more, so it needs more equity.
    expect(withKeep).toBeGreaterThan(withRelease);
    account.balance = withRelease + (withKeep - withRelease) / 2n;
    // At that equity only the margin tells the two apart.
    expect(fill(false)).toMatchObject({ ok: false, reject: { kind: "insufficient_margin" } });
    expect(fill(true).ok).toBe(true);
    const seen = triggerResting(state);
    expect(seen.filter((e) => e.type === "fill")).toHaveLength(1);
    expect(seen.filter((e) => e.type === "order_cancelled")).toMatchObject([{ reason: "unfillable" }]);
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

describe("when two refusals of a guaranteed stop apply", () => {
  it("reports the cap before the margin for a fill that breaks both, as the engine does", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy", { stop_loss: off(node, -300), guaranteed_stop: true });
    relist(node, { cap_bps: 1 });
    // An account whose balance could not carry the larger position either.
    node.client.state.account(ME).balance = 1n;
    expect(rejection((await order(node, "0.1", "buy")).events)).toMatchObject({ reason: { kind: "guaranteed_stop_cap", scope: "market" } });
  });

  it("reports the working order place before the margin for a first guaranteed stop that needs both", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    // Fill every working order place the account has.
    for (let placed = 0; placed < 100; placed += 1) {
      if (rejection((await order(node, "0.01", "buy", { kind: { kind: "limit", price: off(node, -5_000) } })).events) !== undefined) break;
    }
    node.client.state.account(ME).balance = 1n;
    const result = await node.client.setPositionLevels({ account: ME, market: 1, stop_loss: off(node, -300), guaranteed_stop: true, auth: auth(node) });
    expect(rejection(result.events)).toMatchObject({ client_id: 0, reason: { kind: "tier_order_limit", tier: 0 } });
  });
});

describe("an account's premiums", () => {
  it("add up across positions in several markets, and leave the others' when one position goes", async () => {
    const node = await funded(100_000);
    const state = node.client.state;
    const eth = (bps: number) => fixedToWire(state.markets.get(2)?.mid ?? 0n) && fixedToWire((state.markets.get(2)?.mid ?? 0n) + ((state.markets.get(2)?.mid ?? 0n) * BigInt(bps)) / 10_000n);
    const btcStop = off(node, -300);
    const ethStop = eth(-300);
    await order(node, "0.1", "buy", { stop_loss: btcStop, guaranteed_stop: true });
    await order(node, "1", "buy", { stop_loss: ethStop, guaranteed_stop: true }, 2);
    const premiums = (await read(node)).guaranteed_stops ?? {};
    expect(Object.keys(premiums).sort()).toEqual(["1", "2"]);
    const [btcPremium, ethPremium] = [fixedFromWire(premiums[1] ?? "0"), fixedFromWire(premiums[2] ?? "0")];
    expect(btcPremium).toBe(premiumAt(btcStop));
    expect(reserveOf(state, state.account(ME))).toBe(btcPremium + ethPremium);
    await order(node, "0.1", "sell");
    const left = (await read(node)).guaranteed_stops ?? {};
    expect(Object.keys(left)).toEqual(["2"]);
    expect(reserveOf(state, state.account(ME))).toBe(ethPremium);
  });
});
