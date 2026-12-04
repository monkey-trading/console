/** Take-profit, stop-loss and trailing-stop levels in words: the ticket's and the position editor's help and refusals, and the log's lines. */

import type { LevelEvent, LevelKind, LevelReject, LevelsRemovedReason } from "./engine/level-types";
import type { MarketId } from "./engine/types";
import { spokenRate } from "./fee-words";
import { decimal } from "./decimal-text";
import { describeGuaranteedFilled, describeGuaranteedReject } from "./guaranteed-words";
import type { Fixed } from "./fixed";
import { roundToPlaces } from "./fixed-rounding";
import { describeKnockOutUnavailable } from "./knock-out-words";
import { formatLevel, levelAbove, MAX_TRAIL_BPS, NO_LEVELS, type LevelRefusal, type Levels } from "./levels";
import { formatMark } from "./price-format";
import type { TicketLimits } from "./tier-view";

/** A problem's first sentence, which says what is wrong without the prices that move with the market: what a live region reads out. */
export function headline(problem: string): string {
  const end = problem.indexOf(". ");
  return end === -1 ? problem : problem.slice(0, end + 1);
}

/** What the levels are, in the ticket's and the position editor's help. */
export const LEVELS_HELP = "A take profit or stop loss closes your entire position when its closing price reaches the level you set. A stop loss may be executed at a worse price than your level if the market gaps.";

/** What a trailing stop does, under its field. */
export const TRAIL_NOTE = "A trailing stop follows the best price the market reaches after it is set, at the distance you choose, and never moves against your position. Like a stop loss, it closes your entire position when its closing price reaches it, and may be executed at a worse price if the market gaps.";

/** What a working order's trailing stop is set from. */
export const TRAIL_RESTING_NOTE = "The trailing stop is set from the market price when this order is executed.";

/** Where a trailing stop starts, from the market price now. */
export const trailStartWords = (price: string): string => `The trailing stop would start at ${price}.`;

/** What the ticket's level fields do to the position an order leaves, by what the order does to the position held: an add keeps a level left empty, a reversal removes the old levels, and a working order's levels apply only once it is executed. */
export const TICKET_LEVELS_NOTES = {
  adds: "This order adds to your position, so each level entered here replaces the current one, and a field left empty keeps it.",
  reverses: "This order reverses your position, so the position's current take profit and stop loss are removed and only the levels entered here apply to the new position.",
  rests: "When this order is executed and adds to your position, each level entered here replaces the current one, and a field left empty keeps it.",
  restsReversing: "When this order is executed and reverses your position, the position's current take profit and stop loss are removed and only the levels entered here apply to the new position.",
  restsReducing: "If this order only reduces your position when it is executed, the levels entered here are discarded.",
} as const;

/** What the position editor's fields do. */
export const EDITOR_LEVELS_NOTE = "Saving replaces the position's levels with the values shown. Leave a field empty to remove that level.";

/** What the Positions panel says once the position whose levels dialog was open has closed. */
export const levelsDialogClosedWords = (symbol: string) => `Your ${symbol} position has been closed, so its take profit and stop loss can no longer be edited. Any changes you had not saved have been discarded.`;

/** Why the take profit and stop loss cannot be checked yet: `why`, or, with none, that they wait for the trading terms. */
export const levelsWait = (why: string | null) => `The take profit and stop loss cannot be checked at the moment. ${why ?? "They will be checked once the trading terms have loaded."}`;

/** An order that only reduces a position has nothing for levels to protect. */
export const REDUCING_ORDER_LEVELS = "A take profit and stop loss cannot be set on this order. It only reduces your position, so there is no new position for the levels to protect. Clear both fields, or set the levels on the position in the Positions list.";

/** What Cancel all's confirmation says while the account holds levels. */
export const CANCEL_ALL_KEEPS_LEVELS = "Cancel all does not remove the take-profit and stop-loss levels on your positions, which stay in place.";

/** What Close all's confirmation says while a position it closes holds levels. */
export const CLOSE_ALL_REMOVES_LEVELS = "Closing these positions also removes their take-profit and stop-loss levels.";

const NAMES: Record<LevelKind, string> = { take_profit: "take profit", stop_loss: "stop loss" };
const TITLES: Record<LevelKind, string> = { take_profit: "Take profit", stop_loss: "Stop loss" };

/** A level's name in a sentence, or at its start. */
export const levelName = (kind: LevelKind, start = false): string => (start ? TITLES[kind] : NAMES[kind]);

/** What a level is measured from: the closing price of the position, a working order's trigger price, or, for a take profit while that closing price is the console's estimate, the market price. */
export type LevelBasis = "closing" | "trigger" | "mark";

const BASES: Record<LevelBasis, { name: string; text: (price: string) => string; rule: string }> = {
  closing: { name: "closing price", text: (price) => `the current closing price of ${price}`, rule: "In this market" },
  trigger: { name: "trigger price", text: (price) => `the order's trigger price of ${price}`, rule: "In this market" },
  mark: { name: "market price", text: (price) => `the current market price of ${price}`, rule: "While the closing price is an estimate" },
};

/**
 * Why a level is refused before anything is signed, and the nearest level accepted at the market's
 * places: what is wrong, the rule, then the level to set.
 */
export function describeLevelRefusal(refusal: LevelRefusal, long: boolean, places: number, basis: LevelBasis): string {
  const above = levelAbove(refusal.kind, long);
  const name = NAMES[refusal.kind];
  const position = long ? "a long position" : "a short position";
  // The reference is a price like any other on screen; the level to set is exact, rounded away from it.
  const reference = formatMark(refusal.reference, places);
  const basisText = BASES[basis].text(reference);
  const basisName = BASES[basis].name;
  const nearest = formatLevel(roundToPlaces(refusal.bound, places, above ? "up" : "down"), places);
  const direction = above ? "above" : "below";
  const rate = spokenRate(refusal.minDistanceBps);
  const fix = `Set a ${name} of ${nearest} or ${above ? "higher" : "lower"}.`;
  if (refusal.why === "wrong_side") return `${TITLES[refusal.kind]} ${above ? "below" : "above"} the ${basisName}. ${BASES[basis].rule}, a ${name} on ${position} must be ${direction} ${basisText}, by at least ${rate}. ${fix}`;
  return `${TITLES[refusal.kind]} too close to the ${basisName}. ${BASES[basis].rule}, a ${name} on ${position} must be at least ${rate} ${direction} ${basisText}. ${fix}`;
}

/** The node's refusal of a trailing stop whose first stop lay too close to the closing price it was measured from, worded as a distance, since the level it names is one the trader never typed. */
export function describeTrailTooClose(reject: { min_distance_bps: number; reference: string }, trailBps: number): string {
  return `Trailing distance too small. In this market, a stop must be at least ${spokenRate(reject.min_distance_bps)} beyond the closing price, which was ${decimal(reject.reference, 5)} when your request was processed, and a trailing stop of ${spokenRate(trailBps)} started too close to it. Set a larger distance.`;
}

/** A trailing distance outside the market's limits, stopped before anything is signed. */
export const describeTrailBounds = (minBps: number): string => `Trailing distance outside the limits. In this market, a trailing stop must be at least ${spokenRate(minBps)} and at most ${spokenRate(MAX_TRAIL_BPS)}. Enter a distance within those limits.`;

/** A trailing distance whose first stop would lie too close to the closing price, with the nearest distance accepted. */
export function describeTrailRefusal(refusal: LevelRefusal, bps: number, long: boolean, places: number, nearestBps: number | null): string {
  const first = formatLevel(roundToPlaces(refusal.level, places, long ? "down" : "up"), places);
  const reference = formatMark(refusal.reference, places);
  const rate = spokenRate(refusal.minDistanceBps);
  const fix = nearestBps === null ? "Set a larger distance." : `Set a distance of ${spokenRate(nearestBps)} or more.`;
  return `Trailing distance too small. A trailing stop of ${spokenRate(bps)} would start at ${first}, but in this market a stop on ${long ? "a long position" : "a short position"} must be at least ${rate} ${long ? "below" : "above"} the current closing price of ${reference}. ${fix}`;
}

/** The ticket's and the editor's stop for a first pair of levels past the account's working order limit; null while there is room or the tier names no limit. */
export function levelSlotProblem(limits: TicketLimits | null, needsSlot: boolean): string | null {
  if (!needsSlot || limits === null || limits.orderLimit === null || limits.resting < limits.orderLimit) return null;
  return `Working order limit reached. Volume tier ${limits.tier} allows up to ${limits.orderLimit} working orders at a time, and the take profit and stop loss on a position together count as one. Cancel a working order, or remove the levels from another position, to set levels here.`;
}

/**
 * The engine's refusal of a level, after the request reached it: one closer than the market's minimum distance to the price it
 * is measured from, or on the wrong side of it. That price is a position's closing price or a working order's own price, so it
 * is named as the price the level was measured from, to five places as the other refusals name a price, the level as it was set.
 */
export function describeLevelReject(reject: LevelReject): string {
  if (reject.kind === "guaranteed_stop_unavailable" || reject.kind === "guaranteed_stop_cap" || reject.kind === "guaranteed_stop_too_close" || reject.kind === "guaranteed_stop_too_far") return describeGuaranteedReject(reject);
  if (reject.kind === "knock_out_unavailable") return describeKnockOutUnavailable(reject.reason);
  if (reject.kind === "levels_unsupported") return "This server does not support take-profit and stop-loss levels yet.";
  if (reject.kind === "trails_unsupported") return "This server does not support trailing stops yet.";
  if (reject.kind === "trail_out_of_range") return describeTrailBounds(reject.min_bps);
  if (reject.kind === "too_many_trails") return "This market already holds the most trailing stops it allows, so a new trailing stop cannot be set at the moment. Set a stop loss price instead, or try again later.";
  return `The level ${decimal(reject.level)} was not accepted. In this market, a take profit or stop loss must be at least ${spokenRate(reject.min_distance_bps)} beyond the price it is measured from, which was ${decimal(reject.reference, 5)} when your request was processed. Set the level further from that price, on the correct side.`;
}

/** A levels request refused for want of a working order slot, in words that say the levels take one. */
export function describeLevelSlotReject(reject: { kind: "tier_order_limit"; tier: number; max: number } | { kind: "too_many_orders"; max: number }): string {
  const who = reject.kind === "tier_order_limit" ? `Volume tier ${reject.tier} allows` : "Your account can have";
  return `Working order limit reached. ${who} up to ${reject.max} working orders at a time, and the take profit and stop loss on a position together count as one. Cancel a working order, or remove the levels from another position, to set levels here.`;
}

/** The stop an event names, as its name and where it stands: a stop loss at its price, a trailing stop at its distance; null when it names neither. */
function stopOf(event: { stop_loss?: string; trail_bps?: number; guaranteed_stop?: boolean }): { name: string; at: string } | null {
  if (event.stop_loss !== undefined) return { name: event.guaranteed_stop === true ? "guaranteed stop loss" : "stop loss", at: `at ${decimal(event.stop_loss)}` };
  return event.trail_bps === undefined ? null : { name: "trailing stop", at: `at a distance of ${spokenRate(event.trail_bps)}` };
}

/** The levels an event names, as a phrase: `take profit at 105,000 and stop loss at 95,000`. */
function namedLevels(event: { take_profit?: string; stop_loss?: string; trail_bps?: number; guaranteed_stop?: boolean }): string | null {
  const stop = stopOf(event);
  const parts = [event.take_profit === undefined ? null : `take profit at ${decimal(event.take_profit)}`, stop === null ? null : `${stop.name} ${stop.at}`].filter((p) => p !== null);
  return parts.length === 0 ? null : parts.join(" and ");
}

/** Why levels were removed, as the end of a sentence. A split's reason also covers a level it scaled out of range, so it names only the split. */
const REMOVED_BECAUSE: Record<LevelsRemovedReason, string> = {
  closed: "because the position was closed",
  close_all: "because Close all closed the position",
  take_profit: "because the take profit closed the position",
  stop_loss: "because the stop loss closed the position",
  close_out: "because the position was closed out",
  weekend_close_out: "because the position was closed out before the weekend",
  split: "because of a share split",
  reversed: "because the position was reversed",
  not_opened: "because the order did not open or add to a position for the levels to protect",
  too_many_trails: "because this market already holds the most trailing stops it allows",
  trail_unpriceable: "because no valid starting level could be set from the market price",
};

/** The log's line for a level event on `symbol`'s position, as a whole sentence without its full stop, as the log's other lines are. */
export function describeLevelEvent(event: LevelEvent, symbolOf: (id: MarketId) => string): string {
  const symbol = symbolOf(event.market);
  switch (event.type) {
    case "position_levels_set": {
      const { take_profit: take } = event;
      const stop = stopOf(event);
      if (take === undefined && stop === null) return `The take profit and stop loss were removed from the ${symbol} position`;
      if (stop === null) return `The take profit on the ${symbol} position was set at ${decimal(take ?? "0")}, with no stop loss`;
      if (take === undefined) return `The ${stop.name} on the ${symbol} position was set ${stop.at}, with no take profit`;
      return `The take profit on the ${symbol} position was set at ${decimal(take)} and the ${stop.name} ${stop.at}`;
    }
    case "guaranteed_stop_filled": return describeGuaranteedFilled(event, symbol);
    case "position_level_triggered": return `The ${NAMES[event.level]} at ${decimal(event.price)} on ${symbol} was reached, and the whole position was closed`;
    case "position_levels_removed": {
      const named = namedLevels(event) ?? "take profit and stop loss";
      const both = event.take_profit !== undefined && stopOf(event) !== null;
      const where = event.reason === "not_opened" || event.reason === "too_many_trails" || event.reason === "trail_unpriceable" ? `named on the ${symbol} order` : `on ${symbol}`;
      const because = event.reason === "stop_loss" && event.trail_bps !== undefined ? "because the trailing stop closed the position" : REMOVED_BECAUSE[event.reason];
      return `The ${named} ${where} ${both || namedLevels(event) === null ? "were" : "was"} removed ${because}`;
    }
  }
}

/** The levels `levels` names, as the wallet's prompt states them at the market's places: `a take profit at 105,000.00 and a stop loss at 95,000.00`, or a trailing stop of its distance; null for none. */
export function describeNamedLevels(levels: Levels, places: number): string | null {
  const stop = levels.trailBps !== null ? `a trailing stop of ${spokenRate(levels.trailBps)}` : levels.stopLoss === null ? null : `a ${levels.guaranteed ? "guaranteed " : ""}stop loss at ${formatLevel(levels.stopLoss, places)}`;
  const parts = [levels.takeProfit === null ? null : `a take profit at ${formatLevel(levels.takeProfit, places)}`, stop].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" and ");
}

/** What a screen reader hears once a position's levels are saved: what the position now holds. */
export function levelsSavedWords(symbol: string, levels: Levels, places: number, held: Levels = NO_LEVELS): string {
  const take = levels.takeProfit === null ? null : formatLevel(levels.takeProfit, places);
  const stop = levels.stopLoss === null ? null : formatLevel(levels.stopLoss, places);
  if (levels.trailBps !== null) {
    const distance = spokenRate(levels.trailBps);
    return take === null ? `The trailing stop on your ${symbol} position is now set at a distance of ${distance}, and it has no take profit.` : `The take profit on your ${symbol} position is now ${take}, and the trailing stop is set at a distance of ${distance}.`;
  }
  if (take === null && stop === null) {
    // Names the stop a trailing stop's removal took away, as the levels it replaces were.
    const was = held.trailBps !== null ? "trailing stop" : held.guaranteed ? "guaranteed stop loss" : "stop loss";
    return `The take profit and ${was} on your ${symbol} position have been removed.`;
  }
  const name = levels.guaranteed ? "guaranteed stop loss" : "stop loss";
  // A stop the position held guaranteed that is now ordinary no longer holds a premium back.
  const dropped = held.guaranteed && !levels.guaranteed ? " It is no longer guaranteed, so no premium is held back for it." : "";
  if (stop === null) return `The take profit on your ${symbol} position is now ${take}, and it has no stop loss.`;
  if (take === null) return `The ${name} on your ${symbol} position is now ${stop}, and it has no take profit.${dropped}`;
  return `The take profit on your ${symbol} position is now ${take}, and the ${name} is ${stop}.${dropped}`;
}

/** The account notice for a trailing stop an order named whose position it could not attach to: what failed, and that the order was executed without it. */
export function trailNotAttachedSentence(symbol: string, trailBps: number, reason: "too_many_trails" | "trail_unpriceable"): string {
  return `The trailing stop of ${spokenRate(trailBps)} named on your ${symbol} order could not be set ${REMOVED_BECAUSE[reason]}. The order was executed without it.`;
}

/** The account notice's sentence for a level that closed a position: the market, the level as set and the price the position closed at, to five places as History shows a fill's. */
export function levelClosedSentence(kind: LevelKind, symbol: string, level: string, filledAt: string | null, trailBps?: number): string {
  const at = filledAt === null ? "" : ` at ${decimal(filledAt, 5)}`;
  const name = trailBps === undefined || kind !== "stop_loss" ? NAMES[kind] : `trailing stop of ${spokenRate(trailBps)}`;
  return `Your ${name} at ${decimal(level)} on ${symbol} was reached, so the entire position was closed${at}.`;
}

/** What an estimate covers: on the ticket the size the order opens, at the order's price; in the editor the whole position, from its entry. */
export type EstimateBasis = "order" | "position";

/** The level fields' estimate in words: what the level would realise on `basis` before the profit fee, a stop loss's marked as not guaranteed. */
export function describeEstimate(kind: LevelKind, result: Fixed, usd: (value: Fixed) => string, basis: EstimateBasis, guaranteed = false): string {
  const what = result >= 0n ? "Estimated profit" : "Estimated loss";
  const on = basis === "order" ? "for the size this order opens" : "for the whole position";
  return `${what} ${usd(result < 0n ? -result : result)} ${on}, before the profit fee${kind !== "stop_loss" ? "" : guaranteed ? " and the premium" : ", not guaranteed"}`;
}
