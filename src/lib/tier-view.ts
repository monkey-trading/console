/**
 * What the console shows of an account's volume tier: the account panel's standing (tier, volume, the
 * step to the next tier and what each brings) and the ticket's limits in the selected market (best-price
 * size, leverage, resting orders). All of it is the node's: the account read for the account's own
 * figures, the house parameters' tier table for what a tier brings.
 */

import type { MarketId, MarketView, SpreadTier } from "./engine/types";
import { formatFixedPlaces, SCALE, type Fixed } from "./fixed";
import type { HouseParams } from "./house";
import type { AccountModel } from "./models";
import { accountSpreadTiers, benefitsOf, decodeTiers, formatLeverage, nextTier, weekendFloorBps, type Benefits, type NextTier, type TierTerms, type VolumeModel } from "./volume-tier";

/** The account panel's view of the account's tier. */
export interface TierStanding {
  tier: number;
  volume: VolumeModel;
  /** The table, when the parameters read name one: what each tier needs and brings. Null while they are unread or name none. */
  table: TierTerms[] | null;
  /** The step to the next tier; null at the top, and while the table is unread. */
  next: NextTier | null;
}

/** The account's tier standing, or null from a node that predates volume tiers. */
export function tierStanding(account: AccountModel | null, params: HouseParams | null): TierStanding | null {
  const volume = account?.volume;
  if (volume === undefined) return null;
  const table = params === null ? null : decodeTiers(params.volumeTiers ?? []);
  // A table that does not reach the account's tier is not the one its read was taken under: show the figures but no terms.
  const usable = table !== null && table[volume.tier] !== undefined ? table : null;
  return { tier: volume.tier, volume, table: usable, next: usable === null ? null : nextTier(volume, usable) };
}

/** What the account's tier brings in a market, and what the next tier would. */
export function tierBenefits(standing: TierStanding, market: MarketView | undefined, now: number): { now: Benefits; next: Benefits | null } | null {
  const { table } = standing;
  const current = table?.[standing.tier];
  if (table === null || current === undefined) return null;
  const upcoming = table[standing.tier + 1];
  // While a market's weekend margin applies it is the least rate each band charges, whatever the tier's floor, as the node's own leverage counts it.
  const weekendBps = weekendFloorBps(market?.weekend_margin, now);
  return { now: benefitsOf(current, market, weekendBps), next: upcoming === undefined ? null : benefitsOf(upcoming, market, weekendBps) };
}

/** A USD amount of notional with no cents: `$250,000`. */
export function usdWhole(value: Fixed): string {
  return `$${formatFixedPlaces(value, 0)}`;
}

/** A USD amount of notional rounded up to the whole dollar: what is still needed never reads as less than it is. */
export function usdWholeUp(value: Fixed): string {
  return usdWhole(value % SCALE === 0n ? value : value - (value % SCALE) + SCALE);
}

/** What the ticket shows of the account's limits in the selected market. */
export interface TicketLimits {
  tier: number;
  /** The notional, in USD, up to which the account pays the market's first band; null for a market with one band. */
  bestPriceBound: Fixed | null;
  /** The most leverage a position here can take; null before V64. */
  leverage: Fixed | null;
  /** Whether the market's weekend margin, not the tier's floor, sets that leverage now. */
  weekendSets: boolean;
  /** The working orders the tier allows, null where it names none, and the slots the account uses now: one per working order and, from V79, one per position holding levels. */
  orderLimit: number | null;
  resting: number;
  /** How many of those slots are positions' levels. */
  levelSlots: number;
}

/** The limits the account's read gives for `market`, or null from a node that predates volume tiers. */
export function ticketLimits(account: AccountModel | null, market: MarketId, margin: { floorBps: number | null; weekendBps: number } = { floorBps: null, weekendBps: 0 }): TicketLimits | null {
  const volume = account?.volume;
  if (account === null || volume === undefined) return null;
  return {
    tier: volume.tier, bestPriceBound: volume.bestPriceBounds.get(market) ?? null, leverage: account.requirements?.maxLeverage.get(market) ?? null,
    weekendSets: margin.weekendBps > 0 && margin.weekendBps > (margin.floorBps ?? 0),
    orderLimit: volume.maxRestingOrders, ...slotsOf(account),
  };
}

/** The working order slots an account uses: one per working order and, from V79, one per position holding levels (#900, D7). */
export function slotsOf(account: AccountModel): { resting: number; levelSlots: number } {
  const levelSlots = account.positions.filter((p) => p.levels !== undefined).length;
  return { resting: account.orders.length + levelSlots, levelSlots };
}

/**
 * The reason a limit or stop order is stopped at the ticket: the account already rests its tier's most, or too near it for `needed` places (a pair of
 * orders needs two, from V99). Null for a market order or while there is room.
 */
export function orderLimitProblem(limits: TicketLimits | null, resting: boolean, needed = 1): string | null {
  if (limits === null || !resting || limits.orderLimit === null || limits.resting + needed <= limits.orderLimit) return null;
  const counting = limits.levelSlots > 0 ? ", counting the take profit and stop loss on each position as one" : "";
  const [what, place] = needed === 1 ? ["a working order", "to place a new one"] : ["working orders", "until two places are free"];
  const remedy = limits.levelSlots > 0 ? `Cancel ${what} or remove the levels from a position ${place}, or trade more to reach a higher tier.` : `Cancel ${what} ${place}, or trade more to reach a higher tier.`;
  const shortBy = needed === 1 ? "" : ", but a pair needs two free places";
  return `Working order limit reached. Volume tier ${limits.tier} allows up to ${limits.orderLimit} working orders at a time, and you have ${limits.resting}${counting}${shortBy}. ${remedy}`;
}

/** Why the leverage limit applies, for a size the node declines for margin: the tier's limit, named. */
export function leverageReason(limits: TicketLimits | null): string {
  if (limits === null || limits.leverage === null) return "";
  const leverage = formatLeverage(limits.leverage);
  return limits.weekendSets ? ` The higher weekend margin applies in this market, so the maximum leverage is ${leverage}.` : ` Volume tier ${limits.tier} allows leverage of up to ${leverage} in this market.`;
}

/**
 * What the account's tier changes in the console's own pricing of an order in `view`'s market: the
 * margin floor of its initial requirement (V64) and its first spread band's end (V59). Empty while the
 * parameters' table is unread, as the node's quotes then stand for the console's.
 */
export function accountPricing(account: AccountModel | null, params: HouseParams | null, view: MarketView): { marginFloorBps?: number; spreadTiers?: SpreadTier[] } {
  const standing = tierStanding(account, params);
  const terms = standing?.table?.[standing.tier];
  return terms === undefined ? {} : { marginFloorBps: terms.marginFloorBps, spreadTiers: accountSpreadTiers(view.spread_tiers, terms.bestPriceShareBps) };
}

/** The step to the next tier in words: the counted volume left, how many days a day's cap makes of it, and the fewest more days that can cover it. */
export function describeNextTier(next: NextTier): string {
  const days = next.daysLeast === 1 ? "one more day" : `${next.daysLeast} more days`;
  if (next.volumeLeft === 0n) return `To reach tier ${next.tier}, you need to have traded on at least ${next.daysNeeded} days, and each day counts for up to ${usdWhole(next.dayCap)} of volume.`;
  return `To reach tier ${next.tier}, you need a further ${usdWholeUp(next.volumeLeft)} of counted volume. Each day counts for up to ${usdWhole(next.dayCap)}, so reaching it will take at least ${days} of trading.`;
}

/** A share of a charge a tier takes off, in bps of it, as the panel states it: `10%`, or `None`. */
export function describeDiscount(bps: number): string {
  return bps === 0 ? "None" : `${bps / 100}%`;
}

/** A tier's emissions boost, the share it adds to an account's emission weight in bps, as the multiple it weighs: 2,500 is `1.25x`. */
export function describeBoost(bps: number): string {
  return `${(10_000 + bps) / 10_000}x`;
}

/** A best-price bound as the panel states it: the notional a market's first band covers, or that the market has one band. */
export function describeBestPrice(bound: Fixed | null): string {
  return bound === null ? "Any size" : `Up to ${usdWhole(bound)}`;
}

/** The order limit and request rate as the panel states them; a limit the tier does not name is the node's own. */
export function describeLimit(value: number | null): string {
  return value === null ? "Standard" : String(value);
}
