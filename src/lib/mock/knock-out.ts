/**
 * The mock's knock-out markets, as the engine's V103 trades them (`engine_core::knock_out`): a bull or a bear market of another market, bought
 * with a level that is a guaranteed stop, sold only to reduce. The engine holds a bear as a short in its own market and shows the trader a
 * buy and a positive position; the mock does the same, turning an order into the direction it is held in and its fills back into the trader's.
 */

import type { KnockOutStandingWire, KnockOutWire } from "../engine/knock-out-types";
import type { EngineEvent, MarketId, OrderRequest, Reject, Side } from "../engine/types";
import { absFixed, fixedFromWire, fixedToWire, parseFixed, type Fixed } from "../fixed";
import { mulBpsRounded, mulRounded } from "../fixed-rounding";
import { guaranteedMaxDistanceBps, guaranteedMinDistanceBps, guaranteedMultipleBps, guaranteedTooFar } from "../levels";
import { marginFloorOf, tierOfAccount } from "./accounts";
import { premiumOf, premiumsOf, specOf } from "./guaranteed";
import type { AccountState, MockState } from "./state";

/** The market's knock-out terms, or undefined for a market that is not one. */
export const knockOutSpec = (state: MockState, market: MarketId): KnockOutWire | undefined => state.markets.get(market)?.listed.spec.knock_out;

const unavailable = (reason: string): Reject => ({ kind: "knock_out_unavailable", reason });
const flip = (side: Side): Side => (side === "buy" ? "sell" : "buy");

/** The side the engine trades a trader's `side` on: a bear's buy is a sale of its own market, held as a short. */
export const heldSide = (state: MockState, market: MarketId, side: Side): Side => (knockOutSpec(state, market)?.direction === "bear" ? flip(side) : side);

/** A signed quantity as the trader sees it: a knock-out position is positive, a bear's held short included. */
export const traderQty = (state: MockState, market: MarketId, qty: Fixed): Fixed => (knockOutSpec(state, market) === undefined ? qty : absFixed(qty));

/** The engine's `knock_out_unavailable` refusals of an order that its terms alone settle (`order.rs`), or null. */
export function orderRefusal(state: MockState, req: Pick<OrderRequest, "market" | "side" | "kind" | "reduce_only" | "stop_loss" | "take_profit" | "trail_bps" | "guaranteed_stop">, held: Fixed): Reject | null {
  if (req.kind.kind !== "market") return unavailable("a knock-out market takes market orders only");
  if (req.side === "sell") {
    if (held === 0n) return unavailable("a sell only reduces a knock-out and there is no position");
    return req.stop_loss !== undefined || req.take_profit !== undefined || req.trail_bps !== undefined || req.guaranteed_stop === true ? unavailable("a sell names no level") : null;
  }
  if (req.reduce_only === true) return unavailable("a buy opens a knock-out and only a sell reduces");
  if (req.stop_loss === undefined || req.guaranteed_stop !== true || req.trail_bps !== undefined) return unavailable("a buy names the knock-out's level as its guaranteed stop");
  return null;
}

/** The refusal of a new level against the account's tier and, for a bear, its bound (`check_knock_out_level`), or null. */
export function levelRefusal(state: MockState, account: AccountState, market: MarketId, level: Fixed, price: Fixed): Reject | null {
  const knock = knockOutSpec(state, market);
  if (knock === undefined) return null;
  const bull = knock.direction === "bull";
  const floorBps = marginFloorOf(state, account);
  const tier = tierOfAccount(state, account).tier;
  if (floorBps > 0) {
    const distance = mulBpsRounded(price, floorBps, "up");
    if (!(bull ? level <= price - distance : level >= price + distance)) return unavailable(`tier ${tier} holds a knock-out's level at least ${floorBps} bps from the price it opens at`);
  }
  const spec = specOf(state, market);
  if (spec?.max_distance_bps !== undefined && floorBps > spec.max_distance_bps) return unavailable(`tier ${tier}'s margin floor is wider than the market's maximum distance`);
  if (!bull && level > mulRounded(price, 2_000_000_000n, "down")) return unavailable("a knock-out's margin is at most its notional: the level lies within twice the price");
  return null;
}

/**
 * The refusal of an add whose held level lies nearer the price it fills at than a new level could: the largest of the tier's margin floor, the market's
 * minimum level distance and the guaranteed stop's minimum, measured from that price (`check_knock_out_add`), or null.
 */
export function addRefusal(state: MockState, account: AccountState, market: MarketId, level: Fixed, price: Fixed, closing: Fixed = price): Reject | null {
  const knock = knockOutSpec(state, market);
  const spec = specOf(state, market);
  if (knock === undefined || spec === undefined) return null;
  // The held level is held to the guaranteed stop's maximum distance at the stress level now, and a bear's to twice the price, as a new level is, before the minimum.
  const max = maxDistanceOf(state, market);
  if (max !== null && guaranteedTooFar(knock.direction === "bull", level, closing, max)) return { kind: "guaranteed_stop_too_far", level: fixedToWire(level), max_distance_bps: max, reference: fixedToWire(closing) };
  if (knock.direction === "bear" && level > mulRounded(closing, 2_000_000_000n, "down")) return unavailable("a knock-out's margin is at most its notional: the level lies within twice the price");
  const stress = state.markets.get(market)?.stress ?? 0;
  const multiple = guaranteedMultipleBps(spec, stress, state.params.stressLevels[stress]?.size_spread_multiplier_bps ?? 10_000) ?? 10_000;
  const bps = Math.max(marginFloorOf(state, account), state.markets.get(market)?.listed.spec.min_level_distance_bps ?? 0, guaranteedMinDistanceBps(spec, multiple));
  const distance = mulBpsRounded(price, bps, "up");
  const far = knock.direction === "bull" ? level <= price - distance : level >= price + distance;
  return far ? null : unavailable("an add needs the held level as far from the price as a new level, so close first");
}

/** Turns a trader's order into the one the engine runs: a bear's sides flip, a sell only reduces. The order's level and levels stay as named. */
export function heldOrder(state: MockState, req: OrderRequest): OrderRequest {
  const sell = req.side === "sell";
  return { ...req, side: heldSide(state, req.market, req.side), reduce_only: sell };
}

/** Shows a fill as the trader made it: a bear's sale is a buy and its position is positive. */
export function traderEvent(state: MockState, event: EngineEvent): EngineEvent {
  if (event.type !== "fill" || knockOutSpec(state, event.market)?.direction !== "bear") return event;
  return { ...event, side: flip(event.side), position: fixedToWire(absFixed(fixedFromWire(event.position))) };
}

/** Each knock-out position's level, premium and margin, in the trader's view, by market. */
export function knockOutStandings(state: MockState, account: AccountState): Record<string, KnockOutStandingWire> {
  const out: Record<string, KnockOutStandingWire> = {};
  const premiums = premiumsOf(state, account);
  for (const [market, held] of account.positions) {
    const levels = account.levels.get(market);
    if (knockOutSpec(state, market) === undefined || levels?.guaranteed !== true || levels.stopLoss === null) continue;
    const margin = mulRounded(absFixed(held.qty), absFixed(held.entry - levels.stopLoss), "up");
    out[String(market)] = { level: fixedToWire(levels.stopLoss), premium: fixedToWire(premiums.get(market) ?? 0n), margin: fixedToWire(margin) };
  }
  return out;
}

/** What a buy of `qty` at `level` would hold back, the position it leaves valued at `price`: the premium at the rate its distance sets and the most it can lose. */
export function openingTerms(state: MockState, market: MarketId, held: { qty: Fixed; entry: Fixed } | undefined, qty: Fixed, level: Fixed, price: Fixed, rate: number | undefined): { premium: Fixed; margin: Fixed } {
  const before = held === undefined ? 0n : absFixed(held.qty);
  const total = before + qty;
  const entry = total === 0n ? price : (before * (held?.entry ?? 0n) + qty * price) / total;
  return { premium: premiumOf(state, market, total, level, rate), margin: mulRounded(total, absFixed(entry - level), "up") };
}

/** The most distance a level may lie from the price under the guaranteed stop's maximum at the stress level now, or null where the market names none. */
export function maxDistanceOf(state: MockState, market: MarketId): number | null {
  const spec = specOf(state, market);
  const level = state.markets.get(market)?.stress ?? 0;
  return spec === undefined ? null : guaranteedMaxDistanceBps(spec, guaranteedMultipleBps(spec, level, state.params.stressLevels[level]?.size_spread_multiplier_bps ?? 10_000) ?? 10_000);
}

export { parseFixed };
