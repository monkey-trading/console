/** Guaranteed stops in words (from V97): what the choice does, the premium and what it holds back, the refusals and the fill. */

import type { LevelReject } from "./engine/level-types";
import { decimal } from "./decimal-text";
import { fixedFromWire, formatUsd, type Fixed } from "./fixed";
import { roundToPlaces } from "./fixed-rounding";
import { spokenRate } from "./fee-words";
import { formatLevel, type LevelRefusal } from "./levels";
import { formatMark } from "./price-format";

/** What a guaranteed stop loss does, under its choice. */
export const GUARANTEE_NOTE = "A guaranteed stop loss closes your entire position at exactly its level, even if the market gaps past it. You pay a premium only if it is triggered, and until then the premium is held back from your free margin.";

/** The premium a guaranteed stop would charge on the position, and that it is held back meanwhile. */
export const guaranteePremiumWords = (premium: string): string => `The premium on this position would be ${premium}, charged only if the stop loss is triggered.`;

/** The premium at the stop's distance, which rises with it where the market charges more for a stop set further out. */
export const guaranteePremiumRisesWords = (premium: string): string => `The premium on this position at this distance would be ${premium}, charged only if the stop loss is triggered. It is higher for a stop set further from the closing price.`;

/** The distances a guaranteed stop may lie at, from the closing price, at the market's stress level now. */
export const guaranteeRangeWords = (min: string, max: string): string => `In this market, a guaranteed stop loss must lie between ${min} and ${max} from the closing price, a range that widens while the market is under stress.`;

/** What the server holds back for a position's guaranteed stop now, from the account read. */
export const premiumHeldWords = (premium: string): string => `The premium currently held back from your free margin for this position is ${premium}.`;

/** Why a guaranteed stop loss's distance cannot be checked yet. */
export const GUARANTEE_TERMS_WAIT = "A guaranteed stop loss cannot be checked at the moment. It will be checked once the trading terms have loaded.";

/** Why a guaranteed stop loss cannot be set or moved nearer while the market cannot trade. */
export const GUARANTEE_SHUT = "While this market is closed or has no price, a guaranteed stop loss can only be moved further away, made an ordinary stop loss, or removed. Try again once the market has a price.";

/** Why a guaranteed stop loss cannot be moved further away, in a market with a maximum distance, while the market has no price to measure it from. */
export const GUARANTEE_NO_MARK = "A guaranteed stop loss in this market cannot be moved at the moment because the market has no price to measure its maximum distance from. Try again once the market has a price.";

/** A guaranteed stop loss closer to the closing price than the market's distance for one, with the nearest level accepted. */
export function describeGuaranteedRefusal(refusal: LevelRefusal, long: boolean, places: number): string {
  const nearest = formatLevel(roundToPlaces(refusal.bound, places, long ? "down" : "up"), places);
  const reference = formatMark(refusal.reference, places);
  const rate = spokenRate(refusal.minDistanceBps);
  return `Guaranteed stop too close to the closing price. In this market, a guaranteed stop loss on a ${long ? "long" : "short"} position must be at least ${rate} ${long ? "below" : "above"} the current closing price of ${reference}, a distance that widens while the market is under stress. Set a stop loss of ${nearest} or ${long ? "lower" : "higher"}.`;
}

/** A guaranteed stop loss further from the closing price than the market allows, with the furthest level accepted. */
export function describeGuaranteedTooFar(level: { bound: Fixed; reference: Fixed; maxDistanceBps: number }, long: boolean, places: number): string {
  const furthest = formatLevel(roundToPlaces(level.bound, places, long ? "up" : "down"), places);
  return `Guaranteed stop too far from the closing price. In this market, a guaranteed stop loss on a ${long ? "long" : "short"} position can be at most ${spokenRate(level.maxDistanceBps)} ${long ? "below" : "above"} the current closing price of ${formatMark(level.reference, places)}, a distance that widens while the market is under stress. Set a stop loss of ${furthest} or ${long ? "higher" : "lower"}, or use an ordinary stop loss.`;
}

/** The engine's reasons for a guaranteed stop it does not offer, in plain words, and any other as a sentence of its own. */
function describeGuaranteedUnavailable(reason: string): string {
  if (reason === "the market offers no guaranteed stops") return "This market does not offer guaranteed stops.";
  if (reason === "guaranteed stops need a later protocol version") return "This server does not support guaranteed stops yet.";
  if (reason === "a guaranteed stop needs a stop loss and no trail") return "A guaranteed stop needs a stop loss price, and a trailing stop cannot be guaranteed.";
  if (reason === "only a market order carries a guaranteed stop") return "Only a market order can carry a guaranteed stop. Set the guarantee on the position once the order has been executed.";
  if (reason.startsWith("the market cannot trade")) return GUARANTEE_SHUT;
  return `A guaranteed stop cannot be set. ${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.$/, "")}.`;
}

/** The engine's refusals of a guaranteed stop, in plain words. */
export function describeGuaranteedReject(reject: Extract<LevelReject, { kind: "guaranteed_stop_unavailable" | "guaranteed_stop_cap" | "guaranteed_stop_too_close" | "guaranteed_stop_too_far" }>): string {
  if (reject.kind === "guaranteed_stop_unavailable") return describeGuaranteedUnavailable(reject.reason);
  if (reject.kind === "guaranteed_stop_cap") return reject.scope === "market" ? "The house has reached the limit it sets on guaranteed stops in this market, so a new guaranteed stop cannot be set at the moment. Set an ordinary stop loss instead, or try again later." : "The house has reached the limit it sets on guaranteed stops across all markets, so a new guaranteed stop cannot be set at the moment. Set an ordinary stop loss instead, or try again later.";
  if (reject.kind === "guaranteed_stop_too_far") return `The guaranteed stop at ${decimal(reject.level)} was not accepted. In this market, a guaranteed stop must be at most ${spokenRate(reject.max_distance_bps)} from the closing price, which was ${decimal(reject.reference, 5)} when your request was processed, and that distance widens while the market is under stress. Set the stop loss nearer that price, or use an ordinary stop loss.`;
  return `The guaranteed stop at ${decimal(reject.level)} was not accepted. In this market, a guaranteed stop must be at least ${spokenRate(reject.min_distance_bps)} beyond the closing price, which was ${decimal(reject.reference, 5)} when your request was processed, and that distance widens while the market is under stress. Set the stop loss further from that price.`;
}

/** The log's line for a guaranteed stop that fired, without its full stop. */
export function describeGuaranteedFilled(event: { level: string; closing_price: string; premium: string }, symbol: string): string {
  return `Your guaranteed stop loss on ${symbol} closed the position at its level of ${decimal(event.level)}, where an ordinary stop loss would have closed it at ${decimal(event.closing_price, 5)}, and a premium of ${formatUsd(fixedFromWire(event.premium))} was charged`;
}

/** The account notice for a guaranteed stop that fired. */
export function guaranteedClosedSentence(symbol: string, level: string, closing: string, premium: string): string {
  return `Your guaranteed stop loss at ${decimal(level)} on ${symbol} was reached, so the entire position was closed at that level, where an ordinary stop loss would have closed it at ${decimal(closing, 5)}, and a premium of ${formatUsd(fixedFromWire(premium))} was charged.`;
}

/** The margin refusal of a request or an order that holds a guaranteed stop's premium back: what the account then requires, and what it has. */
export function describeGuaranteeMargin(reject: { required: string; equity: string }, order: boolean): string {
  const required = formatUsd(fixedFromWire(reject.required));
  const equity = formatUsd(fixedFromWire(reject.equity));
  return order
    ? `Insufficient margin. This order requires ${required} of margin, including the premium held back for its guaranteed stop, and your equity is ${equity}.`
    : `Insufficient margin. With the premium of this guaranteed stop held back, your account requires ${required} of margin, and your equity is ${equity}.`;
}
