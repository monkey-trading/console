/**
 * The trailing stop dev scenario (`TRADING_SCENARIO=trails scripts/dev-trading.sh`): the console's store and actions
 * against a real dev node at the engine's V96. A funded wallet is stopped at the deal ticket for a trailing distance
 * below the market's minimum, one above 50% and one whose first stop is too close to the closing price, and the node
 * refuses the first as the ticket said. It opens a BTC-USD long naming a take profit and a 1% trailing stop, which the
 * position row, the chart and the account read all state. The node restarts with BTC-USD's mock mid 3% higher, which
 * raises the stop, and with the mid back down inside the trail, which leaves it where it was. The wallet moves the
 * distance from the position row, replaces the trailing stop with a stop loss price and sets a trailing stop again, and
 * a last restart with the mid under the stop closes the position in one fill below it.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { markersFor } from "../../src/components/ChartPanel";
import type { EngineEvent, Side } from "../../src/lib/engine/types";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { absFixed, fixedFromWire, fixedToWire, parseFixed, type Fixed } from "../../src/lib/fixed";
import { roundToPlaces } from "../../src/lib/fixed-rounding";
import { checkEditorLevels, type LevelFields } from "../../src/lib/level-check";
import { fieldsOf } from "../../src/lib/level-draft";
import { decodeLevels, NO_LEVELS, offeredTrails, trailStopAt } from "../../src/lib/levels";
import { describeEvent } from "../../src/lib/messages";
import { closingPrice } from "../../src/lib/quotes";
import { attestEligibility, authorizeBrowser, placeOrder } from "../../src/lib/store/actions";
import { setPositionLevels } from "../../src/lib/store/level-actions";
import { ticketFigures } from "../../src/lib/ticket-figures";
import { ticketLevels } from "../../src/lib/ticket-levels";
import { usdConverter } from "../../src/lib/ticket";
import { ticketLimits } from "../../src/lib/tier-view";
import { curl, marketOf, restartNode, sizeFor, SLIPPAGE_BPS, startRig, until, type Rig } from "./trading-kit";

const BTC = 1;
const FUND = "20000";

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const position = () => snapshot().account?.positions.find((p) => p.market === BTC) ?? null;
/** `bps` of BTC-USD's mark away from it, at the market's two places. */
const awayFromMark = (bps: number): Fixed => {
  const mark = marketOf(rig.store, BTC).mark ?? 0n;
  return roundToPlaces(mark + (mark * BigInt(bps)) / 10_000n, 2, "toward-zero");
};
/** The fields with a take profit and the stop as a trailing distance in percent. */
const trailing = (takeProfit: Fixed | null, percent: string): LevelFields => ({ takeProfit: takeProfit === null ? "" : fixedToWire(takeProfit), stopLoss: "", trail: percent, stopMode: "trail", guaranteed: false });

/** The deal ticket's figures and levels for a market order, from the same `ticketFigures` and `ticketLevels` `DealTicket` reads. */
function ticket(side: Side, qty: Fixed, typed: LevelFields) {
  const market = marketOf(rig.store, BTC);
  const order = { side, qty, slippageBps: SLIPPAGE_BPS, resting: false, triggerPrice: null };
  const figures = ticketFigures(snapshot(), market, order);
  return { prices: figures.prices, levels: ticketLevels(snapshot(), market, order, typed, figures) };
}

/** Waits for a live BTC-USD quote, as a trader selects the market to trade it. */
async function quoted(): Promise<void> {
  rig.store.select(BTC);
  await wait(() => snapshot().quotes[BTC] !== undefined && snapshot().quotes[BTC]?.unavailable === undefined, 60_000, "a BTC-USD quote");
}

/** The account's newest history event of `kind` that `match` accepts, waiting for the node's history index, which trails its stream. */
async function newest(kind: string, match: (event: EngineEvent) => boolean = () => true): Promise<EngineEvent> {
  const end = Date.now() + 30_000;
  for (;;) {
    const found = (await rig.store.deps.client.history(ACCOUNT, { kind, limit: 5 })).events.find(match);
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`no ${kind} event in the history`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** What the position editor makes of `fields` against the node's exact whole close, from the same `checkEditorLevels` the dialog reads. */
async function editor(fields: LevelFields) {
  await quoted();
  const held = position();
  if (held === null || held.levels === undefined) throw new Error("no position with levels");
  await wait(() => { const quote = snapshot().quotes[BTC]; return quote !== undefined && closingPrice(quote, "sell", absFixed(held.qty)) !== null; }, 30_000, "the position's closing price");
  const market = marketOf(rig.store, BTC);
  const quote = snapshot().quotes[BTC];
  const closing = quote === undefined ? null : closingPrice(quote, "sell", absFixed(held.qty));
  return checkEditorLevels({
    market, qty: held.qty, entry: held.entry, held: held.levels, closing, noClosing: "", shut: false, capped: null, limits: ticketLimits(snapshot().account, BTC), trails: true, guarantee: null,
    fields, toUsdDown: market.mark === null ? null : usdConverter(market.view, market.mark, "down"),
  });
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("trailing stops against a dev node", () => {
  let take = 0n;
  let stop = 0n;

  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: FUND });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed(FUND));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
  });

  it("offers the choice once the node runs V96, and stops a distance outside the limits or too close to the closing price at the ticket", async () => {
    await quoted();
    const market = marketOf(rig.store, BTC);
    expect(snapshot().protocolVersion).toBeGreaterThanOrEqual(96);
    expect(offeredTrails(market.view, snapshot().protocolVersion)).toBe(true);
    const qty = sizeFor(market, 20_000);
    const limits = "Trailing distance outside the limits. In this market, a trailing stop must be at least 0.3% and at most 50%. Enter a distance within those limits.";
    expect(ticket("buy", qty, trailing(null, "0.2")).levels).toMatchObject({ blocked: true, problems: { stop_loss: limits } });
    expect(ticket("buy", qty, trailing(null, "60")).levels).toMatchObject({ blocked: true, problems: { stop_loss: limits } });
    const close = ticket("buy", qty, trailing(null, "0.3")).levels;
    expect(close?.blocked).toBe(true);
    expect(close?.problems.stop_loss).toMatch(/^Trailing distance too small\. A trailing stop of 0\.3% would start at [\d,.]+, but in this market a stop on a long position must be at least 0\.3% below the current closing price of [\d,.]+\. Set a distance of 0\.\d+% or more\.$/);
  });

  it("is refused by the node for a distance below the limit, sent past the ticket, with the refusal worded at the ticket", async () => {
    const qty = sizeFor(marketOf(rig.store, BTC), 20_000);
    const { prices } = ticket("buy", qty, trailing(null, "1"));
    const posted = rig.posted.length;
    expect(await placeOrder(rig.store, { market: BTC, side: "buy", qty, kind: { kind: "market", quoted: prices.price ?? 0n, slippageBps: SLIPPAGE_BPS }, reduceOnly: false, levels: { takeProfit: null, stopLoss: null, trailBps: 20, guaranteed: false } })).toBe(false);
    expect(rig.posted.length).toBe(posted + 1);
    expect(snapshot().notices.ticket?.text).toBe("Trailing distance outside the limits. In this market, a trailing stop must be at least 0.3% and at most 50%. Enter a distance within those limits.");
    expect(position()).toBeNull();
  });

  it("opens a long from the ticket with a take profit 20% away and a 1% trailing stop, which the position row, the chart and the account read all state", async () => {
    await quoted();
    const market = marketOf(rig.store, BTC);
    const qty = sizeFor(market, 20_000);
    // Far above every price the scenario moves the mid to, so only the trailing stop closes the position.
    take = awayFromMark(2_000);
    const { prices, levels } = ticket("buy", qty, trailing(take, "1"));
    expect(levels).toMatchObject({ blocked: false, general: null, named: { takeProfit: take, stopLoss: null, trailBps: 100, guaranteed: false } });
    expect(levels?.trailNote).toMatch(/^The trailing stop would start at [\d,.]+\.$/);
    expect(await placeOrder(rig.store, { market: BTC, side: "buy", qty, kind: { kind: "market", quoted: prices.price ?? 0n, slippageBps: SLIPPAGE_BPS }, reduceOnly: false, levels: levels?.named ?? NO_LEVELS })).toBe(true);
    await wait(() => position()?.levels?.trailBps === 100 && position()?.trailingStop !== undefined, 30_000, "the position's trailing stop");
    const read = await rig.store.deps.client.account(ACCOUNT);
    const wire = read.levels?.[String(BTC)];
    expect(wire).toMatchObject({ take_profit: fixedToWire(take), trail_bps: 100 });
    expect(wire).not.toHaveProperty("stop_loss");
    expect(position()?.levels).toEqual(decodeLevels(wire));
    stop = fixedFromWire(wire?.trailing_stop ?? "0");
    expect(position()?.trailingStop).toBe(stop);
    // The stop stands 1% below the index the long opened at, which is the mark within the feed's moves since the quote.
    const mark = marketOf(rig.store, BTC).mark ?? 0n;
    expect(stop).toBeGreaterThan(mark - (mark * 150n) / 10_000n);
    expect(stop).toBeLessThan(mark - (mark * 50n) / 10_000n);
    const lines = markersFor(snapshot(), marketOf(rig.store, BTC)).filter((line) => line.style === "solid");
    expect(lines.map((line) => [line.title, line.price])).toEqual([["Take profit", Number(take) / 1e9], ["Trailing stop", Number(stop) / 1e9]]);
  });

  it("raises the stop once the node restarts with the mid 3% higher, and leaves it where it was when the mid falls back inside the trail", async () => {
    const high = awayFromMark(300);
    await restartNode({ [BTC]: high });
    await wait(() => (position()?.trailingStop ?? 0n) > stop + (stop * 150n) / 10_000n, 150_000, "the raised trailing stop");
    const raised = position()?.trailingStop ?? 0n;
    // 1% below a best price near the restarted mid, which the feed walks a little from where it starts: within 0.1% of 1% under it.
    expect(raised).toBeGreaterThanOrEqual(trailStopAt(true, high, 100) - high / 1_000n);
    stop = raised;
    await restartNode({ [BTC]: high - (high * 50n) / 10_000n });
    await wait(() => snapshot().account !== null && position() !== null, 150_000, "the account after the restart");
    // The feed walks a little from where the node starts it, so the stop may rise further, but it never falls.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    expect(position()?.trailingStop ?? 0n).toBeGreaterThanOrEqual(stop);
    expect(position()?.levels?.trailBps).toBe(100);
    stop = position()?.trailingStop ?? stop;
  }, 360_000);

  it("moves the distance from the position row in one session-signed request, which attaches the stop afresh", async () => {
    const check = await editor({ ...fieldsOf(position()?.levels ?? NO_LEVELS), trail: "2" });
    expect(check).toMatchObject({ changed: true, blocked: false, named: { trailBps: 200, guaranteed: false } });
    expect(await setPositionLevels(rig.store, BTC, check.named)).toBe(true);
    await wait(() => position()?.levels?.trailBps === 200 && position()?.trailingStop !== undefined, 30_000, "the moved trailing stop");
    expect(await newest("position_levels_set", (e) => e.type === "position_levels_set" && e.trail_bps === 200)).toMatchObject({ take_profit: fixedToWire(take) });
    stop = position()?.trailingStop ?? stop;
  });

  it("is replaced by a stop loss price, and that by a trailing stop, the one named removing the other", async () => {
    const price = awayFromMark(-300);
    const toPrice = await editor({ takeProfit: fixedToWire(take), stopLoss: fixedToWire(price), trail: "2", stopMode: "price", guaranteed: false });
    expect(toPrice).toMatchObject({ changed: true, blocked: false, named: { stopLoss: price, trailBps: null, guaranteed: false } });
    expect(await setPositionLevels(rig.store, BTC, toPrice.named)).toBe(true);
    await wait(() => position()?.levels?.stopLoss === price && position()?.levels?.trailBps === null, 30_000, "the stop loss price");
    expect(position()?.trailingStop).toBeUndefined();
    expect((await rig.store.deps.client.account(ACCOUNT)).levels?.[String(BTC)]).toEqual({ take_profit: fixedToWire(take), stop_loss: fixedToWire(price) });
    const toTrail = await editor({ ...fieldsOf(position()?.levels ?? NO_LEVELS), stopMode: "trail", trail: "1" });
    expect(toTrail).toMatchObject({ changed: true, blocked: false, named: { stopLoss: null, trailBps: 100, guaranteed: false } });
    expect(await setPositionLevels(rig.store, BTC, toTrail.named)).toBe(true);
    await wait(() => position()?.levels?.trailBps === 100 && position()?.levels?.stopLoss === null && position()?.trailingStop !== undefined, 30_000, "the trailing stop again");
    stop = position()?.trailingStop ?? stop;
  });

  it("closes the whole position in one fill below the stop when the node restarts with the mid under it, and History names the stop", async () => {
    // The account notice is read as it is raised, since a status notice does not stay.
    const said: string[] = [];
    const stopWatching = rig.store.subscribe(() => {
      const text = snapshot().notices.account?.text;
      if (text !== undefined && said.at(-1) !== text) said.push(text);
    });
    await restartNode({ [BTC]: stop - stop / 20n });
    await wait(() => snapshot().account !== null && position() === null, 150_000, "the trailing stop's close");
    stopWatching();
    const fired = await newest("position_level_triggered");
    expect(fired).toMatchObject({ level: "stop_loss" });
    const price = fired.type === "position_level_triggered" ? fixedFromWire(fired.price) : 0n;
    // The stop fired at the level it stood at, which only a higher best price since the last read could have raised.
    expect(price).toBeGreaterThanOrEqual(stop);
    const orderId = fired.type === "position_level_triggered" ? fired.order_id : -1;
    const fill = await newest("fill", (e) => e.type === "fill" && e.order_id === orderId);
    expect(fill.type === "fill" ? [fill.position, fixedFromWire(fill.price) < price] : null).toEqual(["0", true]);
    expect(await newest("position_levels_removed")).toMatchObject({ reason: "stop_loss", trail_bps: 100 });
    expect(describeEvent(fired, () => "BTC-USD")).toMatch(/^The stop loss at [\d,.]+ on BTC-USD was reached, and the whole position was closed$/);
    // The stream reconnects after the restart and may resume past the closing command, so the notice is not always raised; when it is, it names the trailing stop.
    for (const text of said) expect(text).toMatch(/^Your trailing stop of 1% at /);
  }, 180_000);
});
