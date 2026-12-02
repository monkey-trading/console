/**
 * The guaranteed stop dev scenario (`TRADING_SCENARIO=guaranteed scripts/dev-trading.sh`): the console's store and actions
 * against a real dev node at the engine's V97. A funded wallet is stopped at the deal ticket for a guaranteed stop inside
 * the market's distance, and the node refuses one on a working order and one too close as the ticket said. It opens a
 * BTC-USD long with a guaranteed stop loss, which the position row, the chart and the account read all state with the
 * premium the server holds back. The wallet makes the stop an ordinary stop loss, which releases the premium, and
 * guarantees it again. A last restart with BTC-USD's mock mid far under the stop closes the position at exactly the
 * stop's level with no spread, the account paying the premium.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { markersFor } from "../../src/components/ChartPanel";
import type { EngineEvent, Side } from "../../src/lib/engine/types";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { absFixed, fixedFromWire, fixedToWire, parseFixed, type Fixed } from "../../src/lib/fixed";
import { roundToPlaces } from "../../src/lib/fixed-rounding";
import { checkEditorLevels, type LevelFields } from "../../src/lib/level-check";
import { fieldsOf } from "../../src/lib/level-draft";
import { guaranteeTermsOf } from "../../src/lib/guarantee-terms";
import { guaranteedPremium, guaranteedSpecOf, NO_LEVELS } from "../../src/lib/levels";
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
/** The fields with the stop loss price typed, guaranteed or not. */
const stopFields = (stopLoss: Fixed | null, guaranteed: boolean): LevelFields => ({ takeProfit: "", stopLoss: stopLoss === null ? "" : fixedToWire(stopLoss), trail: "", stopMode: "price", guaranteed });

/** The deal ticket's figures and levels for a market order, from the same `ticketFigures` and `ticketLevels` `DealTicket` reads. */
function ticket(side: Side, qty: Fixed, typed: LevelFields, resting = false) {
  const market = marketOf(rig.store, BTC);
  const order = { side, qty, slippageBps: SLIPPAGE_BPS, resting, triggerPrice: resting ? awayFromMark(-500) : null };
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
    market, qty: held.qty, entry: held.entry, held: held.levels, closing, noClosing: "", shut: false, capped: null, limits: ticketLimits(snapshot().account, BTC), trails: true, guarantee: guaranteeTermsOf(market, snapshot().protocolVersion, snapshot().houseParams?.stressLevels, market.stress),
    fields, toUsdDown: market.mark === null ? null : usdConverter(market.view, market.mark, "down"),
  });
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("guaranteed stops against a dev node", () => {
  let stop = 0n;
  let premium = 0n;

  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: FUND });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed(FUND));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
  });

  it("offers the choice once the node runs V97 and the market lists terms, and stops a stop too close to the closing price at the ticket", async () => {
    await quoted();
    const market = marketOf(rig.store, BTC);
    expect(snapshot().protocolVersion).toBeGreaterThanOrEqual(97);
    expect(guaranteedSpecOf(market.view, snapshot().protocolVersion)).toMatchObject({ premium_tenth_bps: 50, min_distance_bps: 100 });
    const qty = sizeFor(market, 20_000);
    const close = ticket("buy", qty, stopFields(awayFromMark(-50), true)).levels;
    expect(close).toMatchObject({ guarantee: true, blocked: true });
    expect(close?.problems.stop_loss).toMatch(/^Guaranteed stop too close to the closing price\. In this market, a guaranteed stop loss on a long position must be at least 1% below the current closing price of [\d,.]+, a distance that widens while the market is under stress\. Set a stop loss of [\d,.]+ or lower\.$/);
    expect(ticket("buy", qty, stopFields(awayFromMark(-300), true)).levels).toMatchObject({ blocked: false });
    // A working order is not offered it.
    expect(ticket("buy", qty, stopFields(awayFromMark(-600), true), true).levels).toMatchObject({ guarantee: false, named: { guaranteed: false } });
  });

  it("is refused by the node for a stop too close and for a working order, sent past the ticket, with the refusals worded at the ticket", async () => {
    const market = marketOf(rig.store, BTC);
    const qty = sizeFor(market, 20_000);
    const { prices } = ticket("buy", qty, stopFields(null, false));
    const posted = rig.posted.length;
    const tooClose = { takeProfit: null, stopLoss: awayFromMark(-50), trailBps: null, guaranteed: true };
    expect(await placeOrder(rig.store, { market: BTC, side: "buy", qty, kind: { kind: "market", quoted: prices.price ?? 0n, slippageBps: SLIPPAGE_BPS }, reduceOnly: false, levels: tooClose })).toBe(false);
    expect(snapshot().notices.ticket?.text).toMatch(/^The guaranteed stop at [\d,.]+ was not accepted\. In this market, a guaranteed stop must be at least 1% beyond the closing price/);
    const resting = { ...tooClose, stopLoss: awayFromMark(-600) };
    expect(await placeOrder(rig.store, { market: BTC, side: "buy", qty, kind: { kind: "limit", price: awayFromMark(-500) }, reduceOnly: false, levels: resting })).toBe(false);
    expect(snapshot().notices.ticket?.text).toBe("Only a market order can carry a guaranteed stop. Set the guarantee on the position once the order has been executed.");
    expect(rig.posted.length).toBe(posted + 2);
    expect(position()).toBeNull();
  });

  it("opens a long from the ticket with a guaranteed stop loss, which the position row, the chart and the account read all state with its premium", async () => {
    await quoted();
    const market = marketOf(rig.store, BTC);
    const qty = sizeFor(market, 20_000);
    stop = awayFromMark(-300);
    const { prices, levels } = ticket("buy", qty, stopFields(stop, true));
    expect(levels).toMatchObject({ blocked: false, named: { stopLoss: stop, guaranteed: true } });
    expect(levels?.guaranteeNote).toMatch(/^The premium on this position would be \$[\d,.]+, charged only if the stop loss is triggered\.$/);
    expect(await placeOrder(rig.store, { market: BTC, side: "buy", qty, kind: { kind: "market", quoted: prices.price ?? 0n, slippageBps: SLIPPAGE_BPS }, reduceOnly: false, levels: levels?.named ?? NO_LEVELS })).toBe(true);
    await wait(() => position()?.levels?.guaranteed === true && position()?.guaranteedPremium !== undefined, 30_000, "the position's guaranteed stop");
    const read = await rig.store.deps.client.account(ACCOUNT);
    expect(read.levels?.[String(BTC)]).toEqual({ stop_loss: fixedToWire(stop), guaranteed_stop: true });
    const held = position();
    if (held === null) throw new Error("no position");
    const spec = guaranteedSpecOf(marketOf(rig.store, BTC).view, snapshot().protocolVersion);
    if (spec === null) throw new Error("no terms");
    // The market's rate on the position's value at the stop's level, rounded up: what the server says it holds back.
    premium = guaranteedPremium(held.qty, stop, spec, (amount) => amount);
    expect(fixedFromWire(read.guaranteed_stops?.[String(BTC)] ?? "0")).toBe(premium);
    expect(held.guaranteedPremium).toBe(premium);
    expect(markersFor(snapshot(), marketOf(rig.store, BTC)).filter((line) => line.style === "solid").map((line) => [line.title, line.price])).toEqual([["Guaranteed stop loss", Number(stop) / 1e9]]);
  });

  it("makes the stop an ordinary stop loss from the position row, which releases the premium, and guarantees it again", async () => {
    const ordinary = await editor({ ...fieldsOf(position()?.levels ?? NO_LEVELS), guaranteed: false });
    expect(ordinary).toMatchObject({ changed: true, blocked: false, named: { stopLoss: stop, guaranteed: false } });
    expect(await setPositionLevels(rig.store, BTC, ordinary.named)).toBe(true);
    await wait(() => position()?.levels?.guaranteed === false && position()?.guaranteedPremium === undefined, 30_000, "the ordinary stop loss");
    expect((await rig.store.deps.client.account(ACCOUNT)).guaranteed_stops).toBeUndefined();
    const again = await editor({ ...fieldsOf(position()?.levels ?? NO_LEVELS), guaranteed: true });
    expect(again).toMatchObject({ changed: true, blocked: false, named: { guaranteed: true } });
    expect(await setPositionLevels(rig.store, BTC, again.named)).toBe(true);
    await wait(() => position()?.levels?.guaranteed === true && position()?.guaranteedPremium === premium, 30_000, "the guaranteed stop again");
    expect(await newest("position_levels_set", (e) => e.type === "position_levels_set" && e.guaranteed_stop === true)).toMatchObject({ stop_loss: fixedToWire(stop) });
  });

  it("closes the whole position at exactly the stop's level with no spread when the node restarts with the mid far under it, the account paying the premium", async () => {
    const before = snapshot().account?.balance ?? 0n;
    await restartNode({ [BTC]: stop - (stop * 5n) / 100n });
    await wait(() => snapshot().account !== null && position() === null, 150_000, "the guaranteed stop's close");
    const filled = await newest("guaranteed_stop_filled");
    if (filled.type !== "guaranteed_stop_filled") throw new Error("no guaranteed fill");
    expect(fixedFromWire(filled.level)).toBe(stop);
    expect(fixedFromWire(filled.closing_price)).toBeLessThan(stop);
    expect(fixedFromWire(filled.premium)).toBe(premium);
    expect(fixedFromWire(filled.shortfall)).toBeGreaterThan(0n);
    const fill = await newest("fill", (e) => e.type === "fill" && e.order_id === filled.order_id);
    expect(fill.type === "fill" ? [fill.position, fixedFromWire(fill.price), fill.spread_bps] : null).toEqual(["0", stop, 0]);
    expect(await newest("position_levels_removed")).toMatchObject({ reason: "stop_loss", guaranteed_stop: true });
    expect(describeEvent(filled, () => "BTC-USD")).toMatch(/^Your guaranteed stop loss on BTC-USD closed the position at its level of [\d,.]+, where an ordinary stop loss would have closed it at [\d,.]+, and a premium of \$[\d,.]+ was charged$/);
    expect(snapshot().account?.balance ?? 0n).toBeLessThan(before);
    expect((await rig.store.deps.client.account(ACCOUNT)).guaranteed_stops).toBeUndefined();
  }, 180_000);
});
