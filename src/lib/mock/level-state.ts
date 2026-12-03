/**
 * The mock's bookkeeping of take-profit and stop-loss levels, as the engine's V79 keeps them on each
 * position (`engine_core::levels`): their setting and removal with its reason, and the working order
 * slots they take.
 */

import type { EngineEvent, LevelsRemovedReason, MarketId, Reject } from "../engine/types";
import type { Fixed } from "../fixed";
import { levelsWire, noLevels, trailStopAt, type Levels } from "../levels";
import { tierOfAccount } from "./accounts";
import { rateFor, recordRate } from "./guaranteed";
import type { AccountState, MockState } from "./state";

/** Most limit and stop orders an account may rest, where its tier names no limit. */
export const MAX_RESTING = 10;

/** What a fill is booked as, which names why a full close removes the position's levels (`FillCause`). */
export type FillCause = "order" | "close_all" | "take_profit" | "stop_loss" | "close_out";

const REMOVAL: Record<FillCause, LevelsRemovedReason> = { order: "closed", close_all: "close_all", take_profit: "take_profit", stop_loss: "stop_loss", close_out: "close_out" };

/**
 * Sets the levels of the account's position in `market`, dropping the entry when none is set, and the event that says so. A trailing
 * stop of a distance the position does not already hold attaches at the market's index now, and a stop of the distance held keeps its best.
 */
export function writeLevels(state: MockState, account: AccountState, address: string, market: MarketId, levels: Levels, reference: Fixed | null = null): EngineEvent {
  // A guaranteed stop's premium rate is recorded when the stop is set or moved, at its distance from the closing price then (V102), and kept while it stands.
  const heldStop = account.levels.get(market);
  if (!levels.guaranteed || levels.stopLoss === null) recordRate(account, market, null);
  else if (!(heldStop?.guaranteed === true && heldStop.stopLoss === levels.stopLoss)) {
    const qty = account.positions.get(market)?.qty ?? 0n;
    recordRate(account, market, reference === null ? null : rateFor(state, market, qty > 0n, levels.stopLoss, reference));
  }
  const heldBps = account.levels.get(market)?.trailBps ?? null;
  const mid = state.markets.get(market)?.mid;
  if (levels.trailBps === null || mid === undefined) account.trailBest.delete(market);
  else if (levels.trailBps !== heldBps) account.trailBest.set(market, mid);
  if (noLevels(levels)) account.levels.delete(market);
  else account.levels.set(market, levels);
  return { type: "position_levels_set", account: address, market, ...levelsWire(levels) };
}

/** The stop the account's trailing stop in `market` stands at now, from the best index price since it attached; null without a trailing stop. */
export function trailingStopOf(account: AccountState, market: MarketId): Fixed | null {
  const bps = account.levels.get(market)?.trailBps ?? null;
  const best = account.trailBest.get(market);
  const qty = account.positions.get(market)?.qty ?? 0n;
  return bps === null || best === undefined || qty === 0n ? null : trailStopAt(qty > 0n, best, bps);
}

/** Moves each trailing stop's best price to the market's index when that is better for its position, while its market trades: a high or low made while it is shut moves no stop. */
export function followTrails(state: MockState): void {
  for (const account of state.accounts.values()) {
    for (const [market, best] of account.trailBest) {
      const runtime = state.markets.get(market);
      const qty = account.positions.get(market)?.qty ?? 0n;
      if (runtime === undefined || !runtime.open || runtime.halted || qty === 0n) continue;
      if (qty > 0n ? runtime.mid > best : runtime.mid < best) account.trailBest.set(market, runtime.mid);
    }
  }
}

/** Removes the levels of the account's position in `market`, if it holds any, with the event naming them and why. */
export function removeLevels(account: AccountState, address: string, market: MarketId, reason: LevelsRemovedReason): EngineEvent | null {
  const held = account.levels.get(market);
  if (held === undefined) return null;
  account.levels.delete(market);
  account.trailBest.delete(market);
  return { type: "position_levels_removed", account: address, market, ...levelsWire(held), reason };
}

/** After a fill took the position from `held` to `left`: removes its levels when the fill closed it or turned it, as the engine's `settle_levels` does. */
export function settleLevels(account: AccountState, address: string, market: MarketId, held: Fixed, left: Fixed, cause: FillCause): EngineEvent | null {
  if (left === 0n) return removeLevels(account, address, market, REMOVAL[cause]);
  if (held !== 0n && (left > 0n) !== (held > 0n)) return removeLevels(account, address, market, "reversed");
  return null;
}

/**
 * The refusal for `needed` new working order slots (a pair takes two, from V99), or null while that many are free: the tier's limit
 * where its table names one (from V66), else the mock's cap; each market holding levels takes one slot (from V79).
 */
export function slotRefusal(state: MockState, account: AccountState, needed = 1): Reject | null {
  const used = account.orders.size + account.levels.size + needed;
  const { tier, terms } = tierOfAccount(state, account);
  if (terms?.maxRestingOrders != null) return used > terms.maxRestingOrders ? { kind: "tier_order_limit", tier, max: terms.maxRestingOrders } : null;
  return used > MAX_RESTING ? { kind: "invalid_order", reason: `your account already has the maximum of ${MAX_RESTING} working orders` } : null;
}
