/**
 * The one-cancels-other dev scenario (`TRADING_SCENARIO=oco scripts/dev-trading.sh`): the console's store and actions against a real
 * dev node at the engine's V99, whose genesis gives a fresh wallet four working order places. A funded wallet is stopped at the ticket
 * for a buy stop below the market price and a sell stop above it, then places a breakout pair, which the account read lists with each
 * leg naming the other. The node restarts with BTC-USD's mock mid 2% higher: the buy stop fills and the sell stop is cancelled with it,
 * and the log and the account notice say so. On the long it holds, the wallet places a pair of exits, stopped at the ticket for a size
 * above the position, and cancels one leg from Orders, which cancels both. A second pair of exits has its take profit filled after a
 * restart with the mid 8% higher, which closes the position and cancels the stop loss. Last, three working orders leave one place:
 * the ticket stops a pair, the node refuses one sent past the ticket as it says, and a single order takes the last place.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { HistoryEvent, RestingOrder } from "../../src/lib/engine/types";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { fixedFromWire, fixedToWire, parseFixed, type Fixed } from "../../src/lib/fixed";
import { roundToPlaces } from "../../src/lib/fixed-rounding";
import { describeEvent } from "../../src/lib/messages";
import { checkPair, offeredPairs, pairOrders, type PairShape } from "../../src/lib/pair";
import { attestEligibility, authorizeBrowser, cancelOrder, placeOrder } from "../../src/lib/store/actions";
import { cancelAll } from "../../src/lib/store/batch-actions";
import { placePair } from "../../src/lib/store/pair-actions";
import { ticketLimits } from "../../src/lib/tier-view";
import { curl, marketOf, restartNode, sizeFor, startRig, until, type Rig } from "./trading-kit";

const BTC = 1;
const FUND = "20000";

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const position = () => snapshot().account?.positions.find((p) => p.market === BTC) ?? null;
const orders = (): RestingOrder[] => snapshot().account?.orders ?? [];
/** `bps` of BTC-USD's mark away from it, at the market's two places. */
const awayFromMark = (bps: number): Fixed => {
  const mark = marketOf(rig.store, BTC).mark ?? 0n;
  return roundToPlaces(mark + (mark * BigInt(bps)) / 10_000n, 2, "toward-zero");
};
/** The account notices raised from now on, in order, apart from one already showing. */
function watchNotices(): { said: string[]; stop: () => void } {
  const said: string[] = [];
  const showing = snapshot().notices.account?.text;
  const stop = rig.store.subscribe(() => {
    const text = snapshot().notices.account?.text;
    if (text !== undefined && text !== showing && said.at(-1) !== text) said.push(text);
  });
  return { said, stop };
}

/** Waits for a live BTC-USD quote, as a trader selects the market to trade it. */
async function quoted(): Promise<void> {
  rig.store.select(BTC);
  await wait(() => snapshot().quotes[BTC] !== undefined && snapshot().quotes[BTC]?.unavailable === undefined, 60_000, "a BTC-USD quote");
}

/** The account's newest history event of `kind` that `match` accepts, waiting for the node's history index, which trails its stream. */
async function newest(kind: string, match: (event: HistoryEvent) => boolean = () => true): Promise<HistoryEvent> {
  const end = Date.now() + 30_000;
  for (;;) {
    const found = (await rig.store.deps.client.history(ACCOUNT, { kind, limit: 10 })).events.find(match);
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`no ${kind} event in the history`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Whether the log holds `first` before `second`: its cursor, `<seq>:<index>`, is the lower. */
const logged = (first: HistoryEvent, second: HistoryEvent): boolean => {
  const [a, b] = [first, second].map((e) => e.cursor.split(":").map(Number));
  return (a?.[0] ?? 0) < (b?.[0] ?? 0) || ((a?.[0] ?? 0) === (b?.[0] ?? 0) && (a?.[1] ?? 0) < (b?.[1] ?? 0));
};

/** What the ticket makes of a pair at these prices (in bps of the mark) and size, from the same `checkPair` `DealTicket` reads. */
function check(shape: PairShape, size: string, away: [number, number]) {
  const held = position()?.qty ?? 0n;
  const market = marketOf(rig.store, BTC);
  const draft = { shape, size, prices: [fixedToWire(awayFromMark(away[0])), fixedToWire(awayFromMark(away[1]))] as [string, string] };
  const result = checkPair(market, draft, held, ticketLimits(snapshot().account, BTC));
  if (result === null) throw new Error("the shape has legs");
  return result;
}

/** Places the pair the ticket would send for these prices, and waits for the account read to list `count` working orders. */
async function place(shape: PairShape, size: string, away: [number, number], count: number): Promise<RestingOrder[]> {
  const ready = check(shape, size, away);
  const pair = pairOrders(ready);
  if (pair === null) throw new Error(`the ticket stops this pair: ${JSON.stringify(ready.priceProblems)} ${JSON.stringify(ready.sizeProblems)} ${ready.pairProblem}`);
  expect(await placePair(rig.store, { market: BTC, qty: ready.qty, orders: pair })).toBe(true);
  await wait(() => orders().length === count, 30_000, `${count} working orders`);
  return [...orders()];
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("one-cancels-other orders against a dev node", () => {
  let size = "";
  let buyStop = 0;
  let sellStop = 0;

  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: FUND });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed(FUND));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
  });

  it("offers the pair once the node runs V99, and stops a buy stop below the market price and a sell stop above it at the ticket", async () => {
    await quoted();
    size = fixedToWire(sizeFor(marketOf(rig.store, BTC), 20_000));
    expect(snapshot().protocolVersion).toBeGreaterThanOrEqual(99);
    expect(offeredPairs(snapshot().protocolVersion)).toBe(true);
    const wrong = check("breakout", size, [-100, 100]);
    expect(wrong.ready).toBe(false);
    expect(wrong.priceProblems[0]).toMatch(/^The buy stop price must be above the market price\. The market price is now [\d,.]+, /);
    expect(wrong.priceProblems[1]).toMatch(/^The sell stop price must be below the market price\. The market price is now [\d,.]+, /);
    expect(check("breakout", size, [100, -100])).toMatchObject({ ready: true, pairProblem: null });
    // The tier gives this wallet four working order places, which the ticket counts both legs against.
    expect(ticketLimits(snapshot().account, BTC)).toMatchObject({ orderLimit: 4, resting: 0 });
  });

  it("places a breakout pair on one nonce, which the account read lists with each leg naming the other", async () => {
    const key = rig.store.sessionKey?.address;
    if (key === undefined) throw new Error("the browser is authorized");
    const before = (await rig.store.deps.client.nonce(key)).next_nonce;
    const rested = await place("breakout", size, [100, -100], 2);
    expect((await rig.store.deps.client.nonce(key)).next_nonce).toBe(before + 1);
    const [buy, sell] = rested;
    expect([buy?.side, buy?.kind.kind, buy?.reduce_only, sell?.side, sell?.kind.kind, sell?.reduce_only]).toEqual(["buy", "stop", false, "sell", "stop", false]);
    expect(buy?.link).toBe(sell?.order_id);
    expect(sell?.link).toBe(buy?.order_id);
    expect(snapshot().notices.ticket).toBeUndefined();
    buyStop = buy?.order_id ?? -1;
    sellStop = sell?.order_id ?? -1;
  });

  it("fills the buy stop when the node restarts with the mid 2% higher and cancels the sell stop with it, the log and the notice saying so", async () => {
    const watching = watchNotices();
    await restartNode({ [BTC]: awayFromMark(200) });
    await wait(() => snapshot().account !== null && position() !== null && orders().length === 0, 150_000, "the buy stop's fill");
    watching.stop();
    expect(position()?.qty ?? 0n).toBeGreaterThan(0n);
    const fill = await newest("fill", (e) => e.type === "fill" && e.order_id === buyStop);
    expect(fill).toMatchObject({ side: "buy" });
    const linked = await newest("order_cancelled", (e) => e.type === "order_cancelled" && e.order_id === sellStop);
    expect(linked).toMatchObject({ reason: "linked" });
    // The notice names the partner from the fill that precedes its cancel, so the log must hold them in that order.
    expect(logged(fill, linked)).toBe(true);
    expect(describeEvent(linked, () => "BTC-USD")).toBe(`Order ${sellStop} cancelled with the order paired with it`);
    // The stream reconnects after the restart and may resume past the command, so the notice is not always raised; when it is, it says what happened.
    for (const text of watching.said) expect(text).toBe(`Order ${buyStop} was executed, so the order paired with it, order ${sellStop}, has been cancelled.`);
  }, 240_000);

  it("stops a pair of exits larger than the position at the ticket, and places one the size of the position, which Orders lists linked", async () => {
    await quoted();
    const held = position()?.qty ?? 0n;
    const whole = fixedToWire(held);
    const over = check("exit", fixedToWire(held + 1_000n), [500, -500]);
    expect(over.ready).toBe(false);
    expect(over.sizeProblems[0]).toMatch(/^The size is larger than your BTC-USD position of [\d,.]+ contracts\./);
    expect(check("exit", whole, [-500, 500]).priceProblems).toEqual([expect.stringContaining("The take profit price must be above"), expect.stringContaining("The stop loss price must be below")]);
    const rested = await place("exit", whole, [500, -500], 2);
    expect(rested.map((o) => [o.side, o.kind.kind, o.reduce_only, o.qty])).toEqual([["sell", "limit", true, whole], ["sell", "stop", true, whole]]);
    expect(rested[0]?.link).toBe(rested[1]?.order_id);
    expect(rested[1]?.link).toBe(rested[0]?.order_id);
  });

  it("cancels both legs when one is cancelled from Orders, the log naming the one cancelled and its pair", async () => {
    const [take, stop] = orders();
    if (take === undefined || stop === undefined) throw new Error("the pair rests");
    const watching = watchNotices();
    await cancelOrder(rig.store, stop.order_id);
    await wait(() => orders().length === 0, 30_000, "both legs cancelled");
    watching.stop();
    expect(watching.said).toEqual([]);
    expect(await newest("order_cancelled", (e) => e.type === "order_cancelled" && e.order_id === stop.order_id)).toMatchObject({ reason: "client" });
    expect(await newest("order_cancelled", (e) => e.type === "order_cancelled" && e.order_id === take.order_id)).toMatchObject({ reason: "linked" });
    expect(position()).not.toBeNull();
  });

  it("fills a take profit after a restart with the mid 8% higher, closing the position and cancelling the stop loss", async () => {
    await quoted();
    const whole = fixedToWire(position()?.qty ?? 0n);
    const [take, stop] = await place("exit", whole, [500, -500], 2);
    if (take === undefined || stop === undefined) throw new Error("the pair rests");
    const watching = watchNotices();
    await restartNode({ [BTC]: awayFromMark(800) });
    await wait(() => snapshot().account !== null && position() === null && orders().length === 0, 150_000, "the take profit's fill");
    watching.stop();
    const fill = await newest("fill", (e) => e.type === "fill" && e.order_id === take.order_id);
    expect(fill.type === "fill" ? [fill.side, fill.position, fixedFromWire(fill.price) >= fixedFromWire(take.kind.kind === "limit" ? take.kind.price : "0")] : null).toEqual(["sell", "0", true]);
    const linked = await newest("order_cancelled", (e) => e.type === "order_cancelled" && e.order_id === stop.order_id);
    expect(linked).toMatchObject({ reason: "linked" });
    expect(logged(fill, linked)).toBe(true);
    for (const text of watching.said) expect(text).toBe(`Order ${take.order_id} was executed, so the order paired with it, order ${stop.order_id}, has been cancelled.`);
  }, 240_000);

  it("stops a pair at the ticket with one place left, has the node refuse one sent past it, and lets a single order take the last place", async () => {
    await quoted();
    const market = marketOf(rig.store, BTC);
    const far = fixedToWire(awayFromMark(-5_000));
    const limit = async () => placeOrder(rig.store, { market: BTC, side: "buy", qty: sizeFor(market, 20_000), kind: { kind: "limit", price: fixedFromWire(far) }, reduceOnly: false });
    for (const placed of [1, 2, 3]) {
      expect(await limit()).toBe(true);
      await wait(() => orders().length === placed, 30_000, `${placed} working orders`);
    }
    const stopped = check("breakout", size, [100, -100]);
    expect(stopped.ready).toBe(false);
    expect(stopped.pairProblem).toBe("Working order limit reached. Volume tier 0 allows up to 4 working orders at a time, and you have 3, but a pair needs two free places. Cancel working orders until two places are free, or trade more to reach a higher tier.");
    // Sent past the ticket, the node refuses it for want of places, and the refusal is worded at the ticket.
    const ready = check("breakout", size, [100, -100]);
    expect(await placePair(rig.store, { market: BTC, qty: ready.qty, orders: [{ ...ready.legs[0], price: awayFromMark(100) }, { ...ready.legs[1], price: awayFromMark(-100) }] })).toBe(false);
    expect(snapshot().notices.ticket?.text).toBe("Working order limit reached. A pair needs two free working order places, and volume tier 0 allows up to 4 working orders at a time. Cancel working orders until two places are free, or trade more to reach a higher tier.");
    expect(orders().length).toBe(3);
    expect(await limit()).toBe(true);
    await wait(() => orders().length === 4, 30_000, "the last place");
    await cancelAll(rig.store);
    await wait(() => orders().length === 0, 30_000, "every order cancelled");
  });
});
