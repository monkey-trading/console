/** Knock-outs in words (from V103): the range of a level, what the order holds back and the engine's refusals. */

import { spokenRate } from "./fee-words";
import { formatUsd, type Fixed } from "./fixed";
import { roundToPlaces } from "./fixed-rounding";
import { formatLevel } from "./levels";
import type { KnockOutRange } from "./knock-out";

/** What a knock-out is, under the ticket's heading. */
export const KNOCK_OUT_NOTE = "A knock-out follows the price of its market. You choose a level when you buy, and if the price reaches it your whole position closes at exactly that level, so you never lose more than the margin held for it.";

/** What the take-profit dialog says of a knock-out, whose level is not the trader's to change. */
export const KNOCK_OUT_PROFIT_HELP = "A take profit closes your entire position when its closing price reaches the level you set. The knock-out's own level is fixed for the life of the position.";

/** Why the level is asked of a buy only. */
export const KNOCK_OUT_SELL_NOTE = "A sell closes the position you hold, or part of it, at the current price. It costs nothing and takes no level.";

/** The range of levels now, with the tier's floor named where it is not zero. */
export function describeKnockOutRange(range: KnockOutRange, bull: boolean, places: number): string {
  if (range.none) return "Your volume tier does not take a knock-out in this market at the moment: its minimum distance from the price is wider than the furthest level the market allows.";
  // The nearest level rounds towards the price and the furthest away from it, so each shown level is one the engine accepts.
  const [nearest, furthest] = bull ? [roundToPlaces(range.nearest, places, "down"), roundToPlaces(range.furthest, places, "up")] : [roundToPlaces(range.nearest, places, "up"), roundToPlaces(range.furthest, places, "down")];
  const from = formatLevel(nearest, places);
  const to = formatLevel(furthest, places);
  const between = range.maxBps === null ? `${bull ? "at or below" : "at or above"} ${from}, at least ${spokenRate(range.minBps)} ${bull ? "below" : "above"} the price` : `between ${bull ? to : from} and ${bull ? from : to}, which is ${spokenRate(range.minBps)} to ${spokenRate(range.maxBps)} ${bull ? "below" : "above"} the price`;
  const floor = range.floorBps > 0 ? ` Your volume tier needs at least ${spokenRate(range.floorBps)}.` : "";
  return `The level must lie ${between}, a range that widens while the market is under stress.${floor}`;
}

/** What a buy would hold back: the most the position can lose, and the premium paid only if the level is reached. */
export function describeKnockOutMargin(margin: Fixed, premium: Fixed): string {
  return `This position can lose at most ${formatUsd(margin)}. A premium of ${formatUsd(premium)} is paid only if the level is reached, and margin is held back for both.`;
}

/** A position's level and the most it can lose, as its row says them. */
export function describeKnockOutHeld(level: string, margin: string): string {
  return `Level ${level}, most you can lose ${margin}`;
}

const SAYINGS: [RegExp, (match: RegExpExecArray) => string][] = [
  [/^a knock-out market takes single market orders only$/, () => "A knock-out is traded with single market orders only, not as part of a pair or a basket."],
  [/^a knock-out market takes market orders only$/, () => "A knock-out is bought and sold with market orders only."],
  [/^a buy opens a knock-out and only a sell reduces$/, () => "A buy opens or adds to a knock-out. To close one, sell it."],
  [/^a buy names the knock-out's level as its guaranteed stop$/, () => "A knock-out buy needs a level. Enter the level at which the position closes."],
  [/^an add names the level the position holds$/, () => "To add to this knock-out, keep the level it already has."],
  [/^a sell only reduces a knock-out and there is no position$/, () => "You hold no position in this knock-out to sell."],
  [/^a sell names no level$/, () => "A sell closes a knock-out and takes no level."],
  [/^a knock-out's level is fixed for the life of the position$/, () => "A knock-out's level cannot be changed. To use another level, close the position and open a new one."],
  [/^an add needs the held level as far from the price as a new level, so close first$/, () => "The level of this position now lies nearer the price than a new level could, so it cannot be added to. Close the position and open it again at a new level."],
  [/^tier (\d+) holds a knock-out's level at least (\d+) bps from the price it opens at$/, (m) => `Your volume tier ${m[1]} needs a knock-out's level to be at least ${spokenRate(Number(m[2]))} from the price it opens at. Set the level further from the price.`],
  [/^tier (\d+)'s margin floor is wider than the market's maximum distance$/, (m) => `Your volume tier ${m[1]} does not take a knock-out in this market: its minimum distance from the price is wider than the furthest level the market allows.`],
  [/^a knock-out's margin is at most its notional: the level lies within twice the price$/, () => "A bear knock-out's level can be at most twice the price."],
];

/** The engine's reason for a knock-out it does not allow, in plain words; one not known reads as a sentence of its own. */
export function describeKnockOutUnavailable(reason: string): string {
  for (const [pattern, say] of SAYINGS) {
    const match = pattern.exec(reason);
    if (match !== null) return say(match);
  }
  return `This knock-out order cannot be placed. ${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.$/, "")}.`;
}
