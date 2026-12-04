/** Tests for the mock's V102 guaranteed-stop terms: the maximum distance, the class stress multiples and the premium that rises with the stop's distance, recorded when the stop is set. */

import { describe, expect, it } from "vitest";

import type { EngineEvent, MarketView } from "../engine/types";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import type { MockNode } from "./index";
import { reserveAfter } from "./guaranteed";
import { auth, funded, ME, order } from "./test-helpers";

const TERMS = { max_distance_bps: 1_000, stress_multiples: { level_1_bps: 70_000, level_2_bps: 150_000 }, premium_slope_milli: 2_000 };
const runtimeOf = (node: MockNode) => {
  const runtime = node.client.state.markets.get(1);
  if (runtime === undefined) throw new Error("BTC-USD is listed");
  return runtime;
};
/** Gives BTC-USD V102's terms on this node's own listing, as the module's listings are shared by every node. */
const relist = (node: MockNode, terms: Partial<NonNullable<MarketView["guaranteed_stop"]>>) => {
  const runtime = runtimeOf(node);
  const held = runtime.listed.spec.guaranteed_stop;
  if (held === undefined) throw new Error("BTC-USD offers guaranteed stops");
  runtime.listed = { ...runtime.listed, spec: { ...runtime.listed.spec, guaranteed_stop: { ...held, ...terms } } };
};
const mid = (node: MockNode): Fixed => runtimeOf(node).mid;
const off = (node: MockNode, bps: number): string => fixedToWire(mid(node) + (mid(node) * BigInt(bps)) / 10_000n);
const setStop = (node: MockNode, stop: string) => node.client.setPositionLevels({ account: ME, market: 1, stop_loss: stop, guaranteed_stop: true, auth: auth(node) });
const rejection = (events: EngineEvent[]) => events.find((e) => e.type === "order_rejected");
const premiumOf = async (node: MockNode) => fixedFromWire((await node.client.account(ME)).guaranteed_stops?.["1"] ?? "0");
/** The premium on 0.1 BTC at `level` at `rate` tenths of a bp, rounded up as the engine rounds. */
const premiumAt = (level: string, rate: bigint): Fixed => {
  const value = fixedFromWire(level) / 10n;
  return (value * rate + 99_999n) / 100_000n;
};
/** The rate in tenths of a bp a premium on 0.1 BTC at `level` was charged at. */
const rateOf = (premium: Fixed, level: string): number => Number((premium * 100_000n) / (fixedFromWire(level) / 10n));

describe("a guaranteed stop's maximum distance", () => {
  it("refuses a stop beyond it as too far, naming the distance and the price it was measured from, and accepts one at it", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    await order(node, "0.1", "buy");
    const far = await setStop(node, off(node, -1_100));
    const refusal = rejection(far.events);
    expect(refusal?.type === "order_rejected" ? refusal.reason : null).toMatchObject({ kind: "guaranteed_stop_too_far", max_distance_bps: 1_000 });
    expect(rejection((await setStop(node, off(node, -990))).events)).toBeUndefined();
  });

  it("widens with the market's stress level by the listing's own multiple, as the minimum does", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    await order(node, "0.1", "buy");
    runtimeOf(node).stress = 1;
    // At level 1 the minimum is 7 times 100 bps and the maximum 7 times 1,000: a stop 1,500 bps out is allowed, one 50 bps out is too close.
    expect(rejection((await setStop(node, off(node, -1_500))).events)).toBeUndefined();
    const near = rejection((await setStop(node, off(node, -500))).events);
    expect(near?.type === "order_rejected" ? near.reason : null).toMatchObject({ kind: "guaranteed_stop_too_close", min_distance_bps: 700 });
  });

  it("is not asked of a market that names none", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    expect(rejection((await setStop(node, off(node, -3_000))).events)).toBeUndefined();
  });
});

describe("a guaranteed stop's premium", () => {
  it("rises with the stop's distance, at the rate set when the stop was set", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    await order(node, "0.1", "buy");
    const level = off(node, -500);
    await setStop(node, level);
    // The stop is measured from the closing price, a spread beyond the mid: about 500 bps out is 400 beyond the minimum, and 2,000 milli-tenths each is 800 tenths more than the listing's 50.
    const far = rateOf(await premiumOf(node), level);
    expect(far).toBeGreaterThan(840);
    expect(far).toBeLessThan(880);
    const nearer = off(node, -200);
    await setStop(node, nearer);
    const near = rateOf(await premiumOf(node), nearer);
    expect(near).toBeGreaterThan(240);
    expect(near).toBeLessThan(280);
  });

  it("does not change when the stress level does, or the listing is relisted, while the stop stands", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    await order(node, "0.1", "buy");
    const level = off(node, -500);
    await setStop(node, level);
    const set = await premiumOf(node);
    runtimeOf(node).stress = 2;
    relist(node, { premium_slope_milli: 4_000 });
    expect(await premiumOf(node)).toBe(set);
  });

  it("is the listing's flat rate for a market that names no slope", async () => {
    const node = await funded(100_000);
    await order(node, "0.1", "buy");
    const level = off(node, -500);
    await setStop(node, level);
    expect(await premiumOf(node)).toBe(premiumAt(level, 50n));
  });
});

describe("a new order naming a guaranteed stop", () => {
  it("holds back the premium at the rate its own distance sets, not the flat rate or a recorded one", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    const account = node.client.state.account(ME);
    const qty = fixedFromWire("0.1");
    const far = fixedFromWire(off(node, -500));
    const near = fixedFromWire(off(node, -150));
    const heldFar = reserveAfter(node.client.state, account, 1, qty, false, { guaranteed: far });
    const heldNear = reserveAfter(node.client.state, account, 1, qty, false, { guaranteed: near });
    // The same units at a distant stop pay a higher rate than a near one, beyond the difference in their value alone.
    expect(Number((heldFar * 1_000_000n) / far)).toBeGreaterThan(Number((heldNear * 1_000_000n) / near) * 2);
  });
});

describe("a guaranteed stop moved further away while the market cannot trade", () => {
  it("is held to the maximum distance of the last mark", async () => {
    const node = await funded(100_000);
    relist(node, TERMS);
    await order(node, "0.1", "buy");
    await setStop(node, off(node, -300));
    runtimeOf(node).open = false;
    const beyond = rejection((await setStop(node, off(node, -1_200))).events);
    expect(beyond?.type === "order_rejected" ? beyond.reason : null).toMatchObject({ kind: "guaranteed_stop_too_far", max_distance_bps: 1_000 });
    expect(rejection((await setStop(node, off(node, -800))).events)).toBeUndefined();
  });
});
