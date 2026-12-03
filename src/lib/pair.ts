/**
 * The deal ticket's one-cancels-other orders (from V99): two limit or stop orders in one market on one signed request, of which a fill
 * of either cancels the other (`crates/core/src/execution/oco.rs`). Two shapes are offered. A breakout is a buy stop above the market
 * price and a sell stop below it, so whichever way the market breaks opens a position. An exit is a take profit (a limit) and a stop
 * loss (a stop) on the closing side of a position, both reduce-only. Both legs take one size.
 *
 * A leg whose price the market has already reached fills at once and cancels the other (`docs/api.md`, "Linked orders"), which defeats
 * the pair, so the ticket stops a price on the wrong side of the market price before anything is signed.
 */

import type { Side } from "./engine/types";
import { absFixed, fixedFromWire, fixedToWire, formatFixedPlaces, mulFixed, parseFixed, type Fixed } from "./fixed";
import type { MarketModel } from "./models";
import { growthOf } from "./pricing";
import { formatMark } from "./price-format";
import { belowMinimum, NO_FX_PRICE, NO_SIZE, parseSize, startingSize, truncateToStep, usdConverter } from "./ticket";
import { orderLimitProblem, type TicketLimits } from "./tier-view";

/** The protocol version from which two orders may be placed as a pair (V99). */
export const PAIRS_PROTOCOL = 99;

/** Whether the node takes a pair: it runs `protocolVersion` V99 or later. */
export function offeredPairs(protocolVersion: number | null): boolean {
  return protocolVersion !== null && protocolVersion >= PAIRS_PROTOCOL;
}

export type PairShape = "breakout" | "exit";

/** One leg of a shape: the order it rests as and the name of its price field. */
export interface PairLeg {
  side: Side;
  kind: "limit" | "stop";
  reduceOnly: boolean;
  /** The name of the price field and of the order, as a trader reads it. */
  name: string;
}

/** The two legs a shape rests, in the order they rest and are checked against the price; null for an exit where no position is held to exit. */
export function pairLegs(shape: PairShape, held: Fixed): [PairLeg, PairLeg] | null {
  if (shape === "breakout") return [{ side: "buy", kind: "stop", reduceOnly: false, name: "Buy stop" }, { side: "sell", kind: "stop", reduceOnly: false, name: "Sell stop" }];
  if (held === 0n) return null;
  const closing: Side = held > 0n ? "sell" : "buy";
  return [{ side: closing, kind: "limit", reduceOnly: true, name: "Take profit" }, { side: closing, kind: "stop", reduceOnly: true, name: "Stop loss" }];
}

/** Whether a leg's price must lie above the market price: a buy stop and a sell limit are reached from below, a sell stop and a buy limit from above. */
export function reachedFromBelow(leg: PairLeg): boolean {
  return (leg.kind === "stop") === (leg.side === "buy");
}

/**
 * The size a pair starts at until the trader types one: an exit takes the whole position, and a breakout the smallest size worth the market's
 * minimum at its lowest leg price typed so far (or at the mark), so a sell stop below the mark is not refused at the size it starts with.
 */
export function startingPairSize(market: MarketModel, shape: PairShape, held: Fixed, prices: readonly [string, string]): string {
  if (shape === "exit") {
    const whole = truncateToStep(absFixed(held));
    return whole > 0n ? fixedToWire(whole) : "";
  }
  const typed = prices.flatMap((text) => { const price = parseFixed(text); return price !== null && price > 0n ? [price] : []; });
  const lowest = typed.length === 0 ? null : typed.reduce((low, price) => (price < low ? price : low));
  return startingSize(market, lowest) ?? "";
}

/** What the ticket holds of a pair being typed: `epoch` counts the shape's changes, `size` is null until the trader types one. */
export interface PairTyped {
  shape: PairShape;
  epoch: number;
  size: string | null;
  prices: [string, string];
}

/** What is typed once the request sent for `sent` in shape epoch `epoch` has been placed: only what it sent clears, and nothing typed for another shape. */
export function afterSend(now: PairTyped, sent: PairDraft, epoch: number): PairTyped {
  if (now.epoch !== epoch) return now;
  return { ...now, size: now.size === sent.size ? null : now.size, prices: [now.prices[0] === sent.prices[0] ? "" : now.prices[0], now.prices[1] === sent.prices[1] ? "" : now.prices[1]] };
}

/** What the trader has typed: the size, and each leg's price in leg order. */
export interface PairDraft {
  shape: PairShape;
  size: string;
  prices: [string, string];
}

/** What the ticket knows of a pair before it is signed. */
export interface PairCheck {
  legs: [PairLeg, PairLeg];
  qty: Fixed;
  /** Each leg's price once it is a price above zero, else null. */
  prices: [Fixed | null, Fixed | null];
  /** What stops the size, what stops each leg's price, and what stops the pair whatever it holds. */
  sizeProblems: string[];
  priceProblems: [string | null, string | null];
  pairProblem: string | null;
  /** Whether nothing stops the pair: it can be signed and sent. */
  ready: boolean;
}

/** A leg with the price it rests at. */
export type PairOrder = PairLeg & { price: Fixed };

/** The two orders of a pair that is ready to send, in leg order; null while anything stops it. */
export function pairOrders(check: PairCheck): [PairOrder, PairOrder] | null {
  const [first, second] = check.prices;
  return check.ready && first !== null && second !== null ? [{ ...check.legs[0], price: first }, { ...check.legs[1], price: second }] : null;
}

/** The prompt under an empty price field. */
const enterPrice = (leg: PairLeg) => `Enter the ${leg.name.toLowerCase()} price.`;

/** The refusal of a price on the wrong side of the market price: what is wrong, why, and what to do. */
function wrongSide(leg: PairLeg, mark: Fixed, places: number): string {
  const above = reachedFromBelow(leg);
  // The first sentence names no price, so it alone is read out as the market moves.
  return `The ${leg.name.toLowerCase()} price must be ${above ? "above" : "below"} the market price. The market price is now ${formatMark(mark, places)}, and a price at or ${above ? "below" : "above"} it would be executed at once and cancel the other order. Enter a ${above ? "higher" : "lower"} price.`;
}

/** The refusal of an exit larger than the position it reduces. */
function pastPosition(market: MarketModel, held: Fixed): string {
  return `The size is larger than your ${market.symbol} position of ${formatFixedPlaces(absFixed(held), 6)} contracts. An exit order cannot be larger than the position. Enter a smaller size.`;
}

/**
 * Checks `draft` for `market` against the account's position (`held`, signed) and working order places. Null for an exit with no position
 * held. A price is judged against the market's mark, the index the engine's stop triggers read.
 */
export function checkPair(market: MarketModel, draft: PairDraft, held: Fixed, limits: TicketLimits | null): PairCheck | null {
  const legs = pairLegs(draft.shape, held);
  if (legs === null) return null;
  const size = parseSize(draft.size);
  const qty = size.kind === "qty" ? size.qty : 0n;
  const sizeProblems: string[] = [];
  if (size.kind === "refused") sizeProblems.push(size.message);
  else if (qty === 0n) sizeProblems.push(NO_SIZE);
  else if (draft.shape === "exit" && qty > absFixed(held)) sizeProblems.push(pastPosition(market, held));
  // `legs` and `draft.prices` are pairs, so each map below gives a pair.
  const parsed = draft.prices.map((text) => parseFixed(text)) as [Fixed | null, Fixed | null];
  const prices = parsed.map((price) => (price !== null && price > 0n ? price : null)) as [Fixed | null, Fixed | null];
  const priceProblems = legs.map((leg, n): string | null => {
    const text = draft.prices[n] ?? "";
    const price = prices[n] ?? null;
    if (text.trim() === "") return enterPrice(leg);
    if (parsed[n] === null) return "Enter the price in digits, such as 61250.50.";
    if (price === null) return "Enter a price above zero.";
    if (market.mark !== null && (reachedFromBelow(leg) ? price <= market.mark : price >= market.mark)) return wrongSide(leg, market.mark, market.places);
    // A leg that opens or adds to a position must be worth the market's minimum at its price, as a single order is.
    const toUsd = usdConverter(market.view, price);
    const grows = qty > 0n && growthOf(held, leg.side === "buy" ? qty : -qty).grows;
    // The engine refuses a growing leg it cannot value, as it refuses a single order, while its FX market has no price.
    if (grows && toUsd === null) return NO_FX_PRICE;
    if (grows && toUsd !== null && toUsd(mulFixed(qty, price)) < fixedFromWire(market.view.min_order_notional)) return belowMinimum(market.view.min_order_notional);
    return null;
  }) as [string | null, string | null];
  const pairProblem = orderLimitProblem(limits, true, 2);
  const ready = sizeProblems.length === 0 && priceProblems.every((problem) => problem === null) && pairProblem === null;
  return { legs, qty, prices, sizeProblems, priceProblems, pairProblem, ready };
}
