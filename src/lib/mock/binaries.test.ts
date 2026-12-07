/** Tests for the mock's binaries on each tick: when expiries fall and ladders list, the settlement window's average, a win, a loss and a void, and the payout rows the history lists. */

import { describe, expect, it } from "vitest";

import type { BinaryStrikeWire } from "../engine/binary-types";
import { fixedFromInt, fixedFromWire, fixedToWire } from "../fixed";
import { nextExpiry, tradableExpiry } from "./binaries";
import { auth, funded, ME, START } from "./test-helpers";
import type { MockNode } from "./index";

const HOUR = 3_600_000;
// START is Wednesday 28 October 2026, 15:00 UTC; the next daily expires on Thursday at 08:00 and the next weekly on Friday.
const THURSDAY_8 = Date.UTC(2026, 9, 29, 8);
const FRIDAY_8 = Date.UTC(2026, 9, 30, 8);

/** BTC-USD's daily strikes nearest below and above the index now. */
async function aroundIndex(node: MockNode): Promise<{ below: BinaryStrikeWire; above: BinaryStrikeWire }> {
  const strikes = (await node.client.binaries()).underlyings[0]?.expiries[0]?.strikes ?? [];
  const mid = node.client.state.markets.get(1)?.mid ?? 0n;
  const below = strikes.filter((s) => fixedFromWire(s.strike) < mid).at(-1);
  const above = strikes.find((s) => fixedFromWire(s.strike) > mid);
  if (below === undefined || above === undefined) throw new Error("no strikes either side of the index");
  return { below, above };
}

/** Moves the clock to `ms` in one-second ticks, as the page's clock does. */
function runTo(node: MockNode, ms: number): void {
  for (let t = node.client.state.now + 1_000; t <= ms; t += 1_000) node.client.tick(t);
}

describe("the mock's expiries", () => {
  it("falls each day at 08:00 UTC and each Friday for a weekly", () => {
    expect(nextExpiry("daily", START)).toBe(THURSDAY_8);
    expect(nextExpiry("weekly", START)).toBe(FRIDAY_8);
    expect(nextExpiry("daily", THURSDAY_8)).toBe(THURSDAY_8 + 24 * HOUR);
    expect(nextExpiry("weekly", FRIDAY_8)).toBe(FRIDAY_8 + 7 * 24 * HOUR);
  });

  it("lists to the first expiry whose cut-off, 45 minutes before it, is still ahead", () => {
    const cutoff = 45 * 60_000;
    expect(tradableExpiry("daily", cutoff, THURSDAY_8 - cutoff - 1)).toBe(THURSDAY_8);
    expect(tradableExpiry("daily", cutoff, THURSDAY_8 - cutoff)).toBe(THURSDAY_8 + 24 * HOUR);
  });
});

describe("the mock's ladders", () => {
  it("lists a daily and a weekly ladder for each underlying at its start, strikes about the index", async () => {
    const node = await funded(1_000);
    const view = await node.client.binaries();
    expect(view.underlyings.map((u) => [u.symbol, u.expiries.map((e) => [e.kind, e.expiry_ms, e.cutoff_ms])])).toEqual([
      ["BTC-USD", [["daily", THURSDAY_8, THURSDAY_8 - 45 * 60_000], ["weekly", FRIDAY_8, FRIDAY_8 - 45 * 60_000]]],
      ["ETH-USD", [["daily", THURSDAY_8, THURSDAY_8 - 45 * 60_000], ["weekly", FRIDAY_8, FRIDAY_8 - 45 * 60_000]]],
    ]);
    const daily = view.underlyings[0]?.expiries[0]?.strikes ?? [];
    expect(daily.map((s) => s.symbol).slice(0, 2)).toEqual(["BTC-USD-20261029-D-61000", "BTC-USD-20261029-D-62000"]);
    expect(daily.every((s) => s.tradable && s.yes !== undefined && fixedFromWire(s.yes.ask) > fixedFromWire(s.yes.bid))).toBe(true);
  });

  it("offsets the weekly's strikes by half a daily step, so no strike is on both", async () => {
    const node = await funded(1_000);
    const [daily, weekly] = (await node.client.binaries()).underlyings[0]?.expiries ?? [];
    const dailyStrikes = new Set(daily?.strikes.map((s) => s.strike));
    expect(weekly?.strikes.some((s) => dailyStrikes.has(s.strike))).toBe(false);
    expect(weekly?.strikes.map((s) => fixedFromWire(s.strike) % fixedFromInt(1_000))).toEqual(weekly?.strikes.map(() => fixedFromInt(500)));
  });

  it("lists the next daily at the cut-off of the one before, so two trade for its last 45 minutes", async () => {
    const node = await funded(1_000);
    node.client.tick(THURSDAY_8 - 45 * 60_000);
    const expiries = (await node.client.binaries()).underlyings[0]?.expiries.map((e) => [e.kind, e.expiry_ms, e.strikes[0]?.tradable]);
    expect(expiries).toEqual([["daily", THURSDAY_8, false], ["daily", THURSDAY_8 + 24 * HOUR, true], ["weekly", FRIDAY_8, true]]);
  });
});

describe("the mock's settlement", () => {
  it("pays a winning side 1 a contract and a losing side nothing, on the window's average, and removes the strikes", async () => {
    const node = await funded(1_000);
    const { below, above } = await aroundIndex(node);
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "buy", qty: "4", kind: { kind: "market", quoted: below.yes?.ask ?? "0" }, auth: auth(node) });
    await node.client.placeOrder({ account: ME, client_id: 2, market: above.market, side: "buy", qty: "3", kind: { kind: "market", quoted: above.yes?.ask ?? "0" }, auth: auth(node) });
    const before = node.client.state.account(ME).balance;
    // Held well inside the two strikes over the window, so the average settles between them.
    const runtime = node.client.state.markets.get(1);
    if (runtime === undefined) throw new Error("no BTC-USD");
    runtime.listed = { ...runtime.listed, sim: { ...runtime.listed.sim, volBps: 0 } };
    runtime.mid = (fixedFromWire(below.strike) + fixedFromWire(above.strike)) / 2n;
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8);
    const settled = node.client.state.log.at(-1)?.events.filter((e) => e.type === "binary_settled") ?? [];
    expect(settled.find((e) => e.type === "binary_settled" && e.market === below.market)).toMatchObject({ yes: true, void: false, holders: 1, paid: "4", average: fixedToWire(runtime.mid) });
    expect(settled.find((e) => e.type === "binary_settled" && e.market === above.market)).toMatchObject({ yes: false, void: false, holders: 1, paid: "0" });
    expect(node.client.state.account(ME).balance).toBe(before + fixedFromInt(4));
    expect((await node.client.account(ME)).binaries).toBeUndefined();
    expect((await node.client.binaries()).underlyings[0]?.expiries.some((e) => e.expiry_ms === THURSDAY_8)).toBe(false);
  });

  it("lists each holder's payout in its history after the tick's own events, and streams none", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "sell", qty: "2", kind: { kind: "market", quoted: below.yes?.bid ?? "0" }, auth: auth(node) });
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8);
    const tick = node.client.state.log.at(-1);
    const page = await node.client.history(ME, { limit: 5 });
    expect(page.events[0]).toMatchObject({ type: "binary_payout", account: ME.toLowerCase(), market: below.market, qty: "-2", question: { underlying_symbol: "BTC-USD", market: below.market }, cursor: `${tick?.seq}:${tick?.events.length}` });
    expect(tick?.events.some((e) => e.type === "binary_payout")).toBe(false);
  });

  it("voids the expiry and refunds what each holder paid when the index was missing for more than five of the window's 30 minutes", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    const before = node.client.state.account(ME).balance;
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "buy", qty: "5", kind: { kind: "market", quoted: below.yes?.ask ?? "0" }, auth: auth(node) });
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8 - 10 * 60_000);
    node.controls.setHalted(1, true);
    runTo(node, THURSDAY_8 - 4 * 60_000 - 1_000);
    node.controls.setHalted(1, false);
    runTo(node, THURSDAY_8);
    const settled = node.client.state.log.at(-1)?.events.find((e) => e.type === "binary_settled" && e.market === below.market);
    expect(settled).toMatchObject({ void: true, yes: false, holders: 1 });
    expect(node.client.state.account(ME).balance).toBe(before);
  });

  it("counts each interval at the index that held through it, not one a move at its end set", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    const runtime = node.client.state.markets.get(1);
    if (runtime === undefined) throw new Error("no BTC-USD");
    runtime.listed = { ...runtime.listed, sim: { ...runtime.listed.sim, volBps: 0 } };
    const held = fixedFromWire(below.strike) + fixedFromInt(100);
    runtime.mid = held;
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8 - 1_000);
    // A move of 5% on the tick that reaches expiry: the second before it held the old index, and the average is the old index.
    runtime.shockBps = -500;
    node.client.tick(THURSDAY_8);
    expect(node.client.state.log.at(-1)?.events.find((e) => e.type === "binary_settled" && e.market === below.market)).toMatchObject({ average: fixedToWire(held), yes: true });
  });

  it("takes a reset account's bets out with it, and their contracts out of the strike's book", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "buy", qty: "4", kind: { kind: "market", quoted: below.yes?.ask ?? "0" }, auth: auth(node) });
    node.controls.resetAccount(ME);
    expect(node.client.state.binaries.holdingsOf(ME).size).toBe(0);
    expect(node.client.state.binaries.strikes.get(below.market)?.book).toEqual({ yes: 0n, no: 0n, yesPaid: 0n, noPaid: 0n });
  });

  // A halt is missing from the tick it is set in, as the quotes stop there; the market opens again at the step after its resumption.
  it("settles a window missing the index for exactly five minutes", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "buy", qty: "5", kind: { kind: "market", quoted: below.yes?.ask ?? "0" }, auth: auth(node) });
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8 - 10 * 60_000);
    node.controls.setHalted(1, true);
    runTo(node, THURSDAY_8 - 5 * 60_000 - 1_000);
    node.controls.setHalted(1, false);
    runTo(node, THURSDAY_8);
    expect(node.client.state.log.at(-1)?.events.find((e) => e.type === "binary_settled" && e.market === below.market)).toMatchObject({ void: false });
  });

  it("voids a window whose index goes missing five minutes and a second before expiry and stays missing through it", async () => {
    const node = await funded(1_000);
    const { below } = await aroundIndex(node);
    await node.client.placeOrder({ account: ME, client_id: 1, market: below.market, side: "buy", qty: "5", kind: { kind: "market", quoted: below.yes?.ask ?? "0" }, auth: auth(node) });
    node.client.tick(THURSDAY_8 - 31 * 60_000);
    runTo(node, THURSDAY_8 - 5 * 60_000 - 1_000);
    node.controls.setHalted(1, true);
    runTo(node, THURSDAY_8);
    expect(node.client.state.log.at(-1)?.events.find((e) => e.type === "binary_settled" && e.market === below.market)).toMatchObject({ void: true });
  });
});
