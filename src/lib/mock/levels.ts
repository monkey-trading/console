/**
 * The mock's take-profit and stop-loss levels, as the engine's V79 checks, attaches and fires them
 * (`levels/request.rs`, `levels/closing.rs`, `levels/trigger.rs`): a level lies at least its market's
 * minimum distance beyond the closing price of the whole position, or a working order's own price, on
 * its own side; it fires when that closing price reaches it, the stop loss first. From V96 the stop
 * loss may be a trailing stop (`levels/trail.rs`), standing a distance behind the best index price
 * since it attached.
 */

import type { EngineEvent, LevelKind, MarketId, OrderRequest, Reject, Side } from "../engine/types";
import { absFixed, fixedToWire, parseFixed, type Fixed } from "../fixed";
import { mulRounded } from "../fixed-rounding";
import { EngineError } from "../engine/client";
import { houseNav } from "./accounts";
import { capRefusal, contributionOf, premiumsOf, specOf, tooCloseRefusal } from "./guaranteed";
import { checkLevels, checkTrailStart, levelOf, levelsWire, MAX_INPUT, MAX_TRAIL_BPS, movedLevels, NO_LEVELS, noLevels, type Levels } from "../levels";
import { fillEvents, fillOrder, liveQuote } from "./execute";
import { followTrails, slotRefusal, trailingStopOf, writeLevels } from "./level-state";
import type { AccountState, MockState } from "./state";

/** What a request names: no level, the levels, or a level the engine does not take: one that is not a price (`Fixed::is_valid_input`), or a stop loss with a trailing stop. */
export type Named = { kind: "none" } | { kind: "levels"; levels: Levels } | { kind: "invalid"; reason: string };

const invalid = (reason: string): Reject => ({ kind: "invalid_order", reason });

/** The levels a request's wire fields name. */
export function namedLevels(wire: { take_profit?: string; stop_loss?: string; trail_bps?: number; guaranteed_stop?: boolean }): Named {
  const guaranteed = wire.guaranteed_stop === true;
  // The node refuses a guaranteed trailing stop with a 400 before the request reaches the log, as no signed struct covers the pair.
  if (guaranteed && wire.trail_bps !== undefined) throw new EngineError(400, "a guaranteed stop needs a stop loss and no trail");
  if (wire.take_profit === undefined && wire.stop_loss === undefined && wire.trail_bps === undefined && !guaranteed) return { kind: "none" };
  if (wire.stop_loss !== undefined && wire.trail_bps !== undefined) return { kind: "invalid", reason: "a stop loss and a trailing stop are not both named" };
  const read = (text: string | undefined): Fixed | null | false => {
    if (text === undefined) return null;
    const value = parseFixed(text);
    return value !== null && value > 0n && value <= MAX_INPUT ? value : false;
  };
  const [takeProfit, stopLoss] = [read(wire.take_profit), read(wire.stop_loss)];
  return takeProfit === false || stopLoss === false ? { kind: "invalid", reason: "level out of range" } : { kind: "levels", levels: { takeProfit, stopLoss, trailBps: wire.trail_bps ?? null, guaranteed } };
}

/** The price a reduce-only close of a whole position of `held` in `market` fills at now, as the engine's `closing_price_at` prices it; null with no price. */
export function closingPrice(state: MockState, address: string, market: MarketId, held: Fixed): Fixed | null {
  const priced = liveQuote(state, address, market, held > 0n ? "sell" : "buy", absFixed(held), held);
  return priced?.kind === "priced" ? priced.price : null;
}

/** The engine's `check_trail_bounds`: a trailing stop's distance from the market's minimum level distance to 50%. */
export function trailBoundsRefusal(state: MockState, market: MarketId, trailBps: number): Reject | null {
  const bps = state.markets.get(market)?.listed.spec.min_level_distance_bps;
  if (bps === undefined) return invalid("the market names no minimum level distance");
  return trailBps >= bps && trailBps <= MAX_TRAIL_BPS ? null : { kind: "trail_out_of_range", bps: trailBps, min_bps: bps, max_bps: MAX_TRAIL_BPS };
}

/**
 * The engine's `check_level_distances` and, for a trailing stop, `check_trail`: each level in `levels` at least the market's minimum
 * distance beyond `reference` on its own side, and a trailing stop's first stop, measured from `mid`, as far beyond it as a stop loss must be.
 */
export function distanceRefusal(state: MockState, market: MarketId, levels: Levels, long: boolean, reference: Fixed, mid: Fixed | undefined = state.markets.get(market)?.mid): Reject | null {
  const bps = state.markets.get(market)?.listed.spec.min_level_distance_bps;
  if (bps === undefined) return invalid("the market names no minimum level distance");
  const refused = checkLevels(levels, long, reference, bps);
  if (refused !== null) return { kind: "level_too_close", level: fixedToWire(refused.level), min_distance_bps: bps, reference: fixedToWire(refused.reference) };
  const guaranteed = guaranteedDistanceRefusal(state, market, levels, long, reference);
  if (guaranteed !== null) return guaranteed;
  if (levels.trailBps === null || mid === undefined) return null;
  const bounds = trailBoundsRefusal(state, market, levels.trailBps);
  if (bounds !== null) return bounds;
  const { first, refusal } = checkTrailStart(levels.trailBps, long, mid, reference, bps);
  return refusal === null ? null : { kind: "level_too_close", level: fixedToWire(first), min_distance_bps: bps, reference: fixedToWire(reference) };
}

const unavailable = (reason: string): Reject => ({ kind: "guaranteed_stop_unavailable", reason });

/** The engine's check of a guaranteed flag that needs no price: a stop loss to guarantee, and a market that offers guaranteed stops. */
export function guaranteeRefusal(state: MockState, market: MarketId, levels: Levels): Reject | null {
  if (!levels.guaranteed) return null;
  if (levels.stopLoss === null || levels.trailBps !== null) return unavailable("a guaranteed stop needs a stop loss and no trail");
  return specOf(state, market) === undefined ? unavailable("the market offers no guaranteed stops") : null;
}

/** The engine's `check_guaranteed_distance` for a guaranteed stop set anew or moved against `reference`, the closing price of a position that is long when `long`. */
export function guaranteedDistanceRefusal(state: MockState, market: MarketId, levels: Levels, long: boolean, reference: Fixed): Reject | null {
  const spec = specOf(state, market);
  if (!levels.guaranteed || levels.stopLoss === null || spec === undefined) return null;
  return tooCloseRefusal(state, market, spec, long, levels.stopLoss, reference);
}

/** The cap check for the guaranteed notional a stop at `level` on `qty` units adds to `address`'s account in `market`; null where it adds none. */
export function guaranteedCapRefusal(state: MockState, account: AccountState, market: MarketId, qty: Fixed, level: Fixed): Reject | null {
  const delta = mulRounded(absFixed(qty), level, "up") - contributionOf(account, market);
  return delta > 0n ? capRefusal(state, market, delta, houseNav(state)) : null;
}

/**
 * The engine's `check_named_levels` at placement: an order naming levels may not be reduce-only, each
 * level must be a valid price, and a working order's lie beyond its own price. A market order's are
 * checked against its fill (`marketOrderLevels`). `price` is a working order's trigger price.
 */
export function checkNamedLevels(state: MockState, req: OrderRequest, price: Fixed | null): Reject | null {
  const named = namedLevels(req);
  if (named.kind === "none") return null;
  if (req.reduce_only === true) return invalid("a reduce-only order names no levels");
  if (named.kind === "invalid") return invalid(named.reason);
  const flagged = guaranteeRefusal(state, req.market, named.levels);
  if (flagged !== null) return flagged;
  if (named.levels.guaranteed && req.kind.kind !== "market") return unavailable("only a market order carries a guaranteed stop");
  // A market order's trailing stop is measured against its fill, but its bounds hold whatever the fill leaves; a working order's is measured from its own price.
  if (price === null) return named.levels.trailBps === null ? null : trailBoundsRefusal(state, req.market, named.levels.trailBps);
  return distanceRefusal(state, req.market, named.levels, req.side === "buy", price, price);
}

/**
 * The engine's `check_order_levels`, run on a market order's priced fill before it is booked: each level
 * set anew or moved lies beyond the closing price of the position the fill leaves on the order's side,
 * and a position holding none has a working order slot free. With no position left on that side there
 * is nothing to check: the levels are dropped after the fill.
 */
export function marketOrderLevels(state: MockState, address: string, account: AccountState, req: { market: MarketId; side: Side; qty: Fixed }, levels: Levels): () => Reject | null {
  return () => {
    const held = account.positions.get(req.market)?.qty ?? 0n;
    const left = held + (req.side === "buy" ? req.qty : -req.qty);
    if (left === 0n || (left > 0n) !== (req.side === "buy")) return null;
    // An add keeps the position's levels; a new position or a reversal takes only the order's.
    const added = held !== 0n && (held > 0n) === (left > 0n);
    const moved = movedLevels(levels, added ? (account.levels.get(req.market) ?? NO_LEVELS) : NO_LEVELS);
    if (!noLevels(moved)) {
      const reference = closingPrice(state, address, req.market, left);
      if (reference === null) return { kind: "no_price" };
      const refused = distanceRefusal(state, req.market, moved, left > 0n, reference);
      if (refused !== null) return refused;
    }
    return account.levels.has(req.market) ? null : slotRefusal(state, account);
  };
}

/** Gives the position a fill on `side` left the levels an order named, each in place of its own, or drops them when the fill left none on that side. */
export function attachLevels(state: MockState, account: AccountState, address: string, market: MarketId, side: Side, levels: Levels): EngineEvent {
  const qty = account.positions.get(market)?.qty ?? 0n;
  if (qty === 0n || (qty > 0n) !== (side === "buy")) return { type: "position_levels_removed", account: address, market, ...levelsWire(levels), reason: "not_opened" };
  const held = account.levels.get(market) ?? NO_LEVELS;
  // A stop loss or a trailing stop the order names replaces the position's stop of either kind.
  const namesStop = levels.stopLoss !== null || levels.trailBps !== null;
  return writeLevels(state, account, address, market, { takeProfit: levels.takeProfit ?? held.takeProfit, stopLoss: namesStop ? levels.stopLoss : held.stopLoss, trailBps: namesStop ? levels.trailBps : held.trailBps, guaranteed: namesStop ? levels.guaranteed : held.guaranteed }, closingPrice(state, address, market, qty));
}

/** The level of the account's position in `market` its closing price reaches now, the stop loss first; null while it reaches neither or the market cannot trade. */
function reachedLevel(state: MockState, address: string, account: AccountState, market: MarketId): LevelKind | null {
  const levels = account.levels.get(market);
  const position = account.positions.get(market);
  const runtime = state.markets.get(market);
  if (levels === undefined || position === undefined || runtime === undefined || !runtime.open || runtime.halted) return null;
  const long = position.qty > 0n;
  const price = closingPrice(state, address, market, position.qty);
  if (price === null) return null;
  const stop = levels.stopLoss ?? trailingStopOf(account, market);
  if (stop !== null && (long ? price <= stop : price >= stop)) return "stop_loss";
  if (levels.takeProfit !== null && (long ? price >= levels.takeProfit : price <= levels.takeProfit)) return "take_profit";
  return null;
}

/** Closes the whole position on its `kind` level at the closing price that reached it, which is the take profit's level or better; a refusal leaves the level for the next price. */
function fireLevel(state: MockState, address: string, account: AccountState, market: MarketId, kind: LevelKind): EngineEvent[] {
  const position = account.positions.get(market);
  const level = kind === "stop_loss" ? (account.levels.get(market)?.stopLoss ?? trailingStopOf(account, market)) : levelOf(account.levels.get(market) ?? NO_LEVELS, kind);
  if (position === undefined || level === null) return [];
  const orderId = state.nextOrderId++;
  // The position as it stands before the fill closes it, which its premium and shortfall are worked out on.
  const qty = position.qty;
  // A guaranteed stop closes at exactly its level with no spread, and the account pays its premium beside the fill (V97).
  const guaranteed = kind === "stop_loss" && account.levels.get(market)?.guaranteed === true;
  const closing = guaranteed ? closingPrice(state, address, market, qty) : null;
  const premium = guaranteed ? (premiumsOf(state, account).get(market) ?? 0n) : 0n;
  const outcome = fillOrder(state, { address, market, side: position.qty > 0n ? "sell" : "buy", qty: absFixed(position.qty), reduceOnly: true, orderId, cause: kind, ...(guaranteed ? { atLevel: level, premium } : {}) });
  if (!outcome.ok) return [];
  const triggered: EngineEvent = { type: "position_level_triggered", account: address, market, level: kind, price: fixedToWire(level), order_id: orderId };
  if (!guaranteed || closing === null) return [triggered, ...fillEvents(outcome)];
  const better = qty > 0n ? level - closing : closing - level;
  const shortfall = mulRounded(absFixed(qty), better > 0n ? better : 0n, "up");
  const filled: EngineEvent = { type: "guaranteed_stop_filled", account: address, market, level: fixedToWire(level), closing_price: fixedToWire(closing), shortfall: fixedToWire(shortfall), premium: fixedToWire(premium), order_id: orderId };
  return [triggered, filled, ...fillEvents(outcome)];
}

/** Fires a level of the account's position in `market` its closing price reaches now, after an entry's fill attached it. */
export function checkAttachedLevels(state: MockState, address: string, account: AccountState, market: MarketId): EngineEvent[] {
  const kind = reachedLevel(state, address, account, market);
  return kind === null ? [] : fireLevel(state, address, account, market, kind);
}

/** Fires every level a price reaches, market by market and account by account, as each price's round runs after resting orders and before close-outs. */
export function triggerLevels(state: MockState): EngineEvent[] {
  followTrails(state);
  return everyAccount(state, (address, account, market) => checkAttachedLevels(state, address, account, market));
}

/** Fires the guaranteed stop losses a price reaches, never a take profit, before any working order fills, so that units a gap buys cannot inherit a guarantee already reached (V97). */
export function triggerGuaranteedStops(state: MockState): EngineEvent[] {
  return everyAccount(state, (address, account, market) => (account.levels.get(market)?.guaranteed === true && reachedLevel(state, address, account, market) === "stop_loss" ? fireLevel(state, address, account, market, "stop_loss") : []));
}

function everyAccount(state: MockState, each: (address: string, account: AccountState, market: MarketId) => EngineEvent[]): EngineEvent[] {
  const events: EngineEvent[] = [];
  for (const market of state.markets.keys()) {
    for (const [address, account] of state.accounts) events.push(...each(address, account, market));
  }
  return events;
}
