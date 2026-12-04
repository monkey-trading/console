/** Knock-outs (from V103): a bull or bear market of another market, bought with a level at which the position closes, with its loss fixed in advance. */

import type { KnockOutWire } from "./engine/knock-out-types";
import type { GuaranteedStopSpecWire, MarketView } from "./engine/types";
import { maxFixed, minFixed, type Fixed } from "./fixed";
import type { AccountModel, MarketModel } from "./models";
import { guaranteedMaxDistanceBps, guaranteedMinDistanceBps, guaranteedReach } from "./levels";

/** The protocol version from which a market may be a knock-out market (V103). */
export const KNOCK_OUT_PROTOCOL = 103;

/** The farthest a bear's level lies above the price, in bps of it: the distance at which its margin equals its value. */
const BEAR_LIMIT_BPS = 10_000;
/** The farthest a bull's level lies below the price, in bps of it: the level stays above zero. */
const BULL_LIMIT_BPS = 9_999;

/** The market's knock-out terms, or null for a market that is not one. */
export function knockOutOf(view: MarketView): KnockOutWire | null {
  const found = (view as MarketView & { knock_out?: KnockOutWire }).knock_out;
  return found !== undefined && (found.direction === "bull" || found.direction === "bear") ? found : null;
}

const SUFFIX = /^(.*)-(BULL|BEAR)$/;

/** The symbol as the lists show it: `BTC / USD`, and for a knock-out market `BTC / USD Bull`. */
export function displaySymbol(symbol: string): string {
  const knock = SUFFIX.exec(symbol);
  return knock === null ? symbol.replace("-", " / ") : `${(knock[1] ?? symbol).replace("-", " / ")} ${knock[2] === "BULL" ? "Bull" : "Bear"}`;
}

/** The underlying's symbol and the direction a knock-out market's symbol names, or null for another symbol. */
export function splitKnockOutSymbol(symbol: string): { underlying: string; direction: "bull" | "bear" } | null {
  const knock = SUFFIX.exec(symbol);
  return knock === null ? null : { underlying: knock[1] ?? symbol, direction: knock[2] === "BULL" ? "bull" : "bear" };
}

/** What the level of a knock-out buy may be now: the distance from the price it must lie at least and at most, and the levels those give. */
export interface KnockOutRange {
  /** The least distance in bps of the price: the largest of the guaranteed stop's minimum at the stress level, the tier's margin floor and the market's own minimum. */
  minBps: number;
  /** The most distance in bps, or null where nothing but the position's value limits it. */
  maxBps: number | null;
  /** The tier's margin floor in bps, which sets the minimum when it is the widest; zero for none. */
  floorBps: number;
  /** The nearest and the furthest level from the price, in the order a bull's (below it) and a bear's (above it) lie. */
  nearest: Fixed;
  furthest: Fixed;
  /** Whether the tier's floor is wider than the furthest level the market allows, so no level is. */
  none: boolean;
}

/**
 * The range the engine allows a knock-out's level (`check_knock_out_level`, `check_guaranteed_distance`) at `price`: at least the widest of the
 * guaranteed stop's minimum distance at the stress multiple, the tier's margin floor and the market's minimum level distance, and at most the
 * guaranteed stop's maximum at that multiple (V102), and for a bear twice the price. The price is the one the order opens at, which the server
 * measures from, so the figures read as the range now.
 */
export function knockOutRange(args: { bull: boolean; price: Fixed; /** The price the order opens at, which the tier's floor is measured from; the price when none is given. */ opening?: Fixed; spec: GuaranteedStopSpecWire; multiplierBps: number; minLevelBps: number; floorBps: number }): KnockOutRange {
  const { bull, price, spec, multiplierBps, minLevelBps, floorBps } = args;
  const opening = args.opening ?? price;
  const minBps = Math.max(guaranteedMinDistanceBps(spec, multiplierBps), floorBps, minLevelBps);
  const limit = bull ? BULL_LIMIT_BPS : BEAR_LIMIT_BPS;
  const named = guaranteedMaxDistanceBps(spec, multiplierBps);
  const maxBps = Math.min(named ?? limit, limit);
  const reach = (bps: number) => guaranteedReach(price, bps);
  // The tier's floor is held against the maximum as the spec names it, before any widening by stress.
  const none = spec.max_distance_bps !== undefined && floorBps > spec.max_distance_bps;
  return { minBps, maxBps: named === null && limit === maxBps ? null : maxBps, floorBps, nearest: bull ? minFixed(price - reach(Math.max(guaranteedMinDistanceBps(spec, multiplierBps), minLevelBps)), opening - guaranteedReach(opening, floorBps)) : maxFixed(price + reach(Math.max(guaranteedMinDistanceBps(spec, multiplierBps), minLevelBps)), opening + guaranteedReach(opening, floorBps)), furthest: bull ? price - reach(maxBps) : price + reach(maxBps), none: none || minBps > maxBps };
}

/**
 * The position's quantity in the direction it gains: a knock-out is held positive whichever way it faces, but a bear gains as the price falls, so
 * its levels and its close are measured as a short's are. Any other position's own.
 */
export const facingQty = (knockOut: KnockOutWire | null, qty: Fixed): Fixed => (knockOut?.direction === "bear" ? -qty : qty);

/**
 * The account as the console's own price estimate reads it for `market`: a bear knock-out's positive position is held as the short it gains as, so
 * buying it back prices a reduction and not an increase to twice its size. Any other account is its own.
 */
export function facingAccount(account: AccountModel | null, market: MarketModel | undefined): AccountModel | null {
  if (account === null || market === undefined || market.knockOut?.direction !== "bear") return account;
  return { ...account, positions: account.positions.map((p) => (p.market === market.id ? { ...p, qty: facingQty(market.knockOut, p.qty) } : p)) };
}
