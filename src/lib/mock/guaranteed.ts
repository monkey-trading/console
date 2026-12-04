/**
 * The mock's guaranteed stops, as the engine's V97 holds them (`engine_core::guaranteed_stop`): a market's listing names the terms, a
 * stop loss may be flagged guaranteed, its premium on the position as it stands is held back in the initial requirement, the house
 * caps the worst-case shortfall of the stops it carries, and a stop that fires closes the position at exactly its level.
 */

import type { GuaranteedStopSpecWire, MarketId, Reject } from "../engine/types";
import { absFixed, fixedToWire, type Fixed } from "../fixed";
import { mulBpsRounded, mulRounded } from "../fixed-rounding";
import { checkLevel, guaranteedMaxDistanceBps, guaranteedMinDistanceBps, guaranteedMultipleBps, guaranteedPremium, guaranteedRateTenthBps, guaranteedTooFar } from "../levels";
import type { AccountState, MockState } from "./state";

/** The share of the house's total cap its guaranteed stops' worst-case shortfall may reach, as the engine's dev genesis labels it. */
const TOTAL_CAP_BPS = 1_000;

/** The market's guaranteed-stop terms, or undefined for a market that offers none. */
export const specOf = (state: MockState, market: MarketId): GuaranteedStopSpecWire | undefined => state.markets.get(market)?.listed.spec.guaranteed_stop;

/** The premium rate each account's guaranteed stop was set at, in tenths of a bp, as the engine records it when the stop is set or moved (V102); a stop with none pays the listing's rate as it stands. */
const RATES = new WeakMap<AccountState, Map<MarketId, number>>();

/** Records, or with null forgets, the rate the account's guaranteed stop in `market` was set at. */
export function recordRate(account: AccountState, market: MarketId, rate: number | null): void {
  const rates = RATES.get(account) ?? new Map<MarketId, number>();
  if (rate === null) rates.delete(market);
  else rates.set(market, rate);
  RATES.set(account, rates);
}

/** The rate recorded for the account's guaranteed stop in `market`, or undefined where it pays the listing's. */
export const recordedRate = (account: AccountState, market: MarketId): number | undefined => RATES.get(account)?.get(market);

/** The rate a guaranteed stop set now at `level` would pay: the listing's, rising with its distance from `reference` where the listing names a slope. */
export function rateFor(state: MockState, market: MarketId, long: boolean, level: Fixed, reference: Fixed): number | null {
  const spec = specOf(state, market);
  return spec === undefined || spec.premium_slope_milli === undefined ? null : guaranteedRateTenthBps(spec, long, level, reference, distanceBps(state, market, spec));
}

/** The premium a guaranteed stop at `level` would charge on `qty` units, in USD rounded up, at `rate` where one was recorded; the mock's markets all quote in USD. */
export function premiumOf(state: MockState, market: MarketId, qty: Fixed, level: Fixed, rate?: number): Fixed {
  const spec = specOf(state, market);
  return spec === undefined ? 0n : guaranteedPremium(qty, level, spec, (amount) => amount, rate);
}

/** The premium each of the account's guaranteed stops would charge now on its position, by market. */
export function premiumsOf(state: MockState, account: AccountState): Map<MarketId, Fixed> {
  const out = new Map<MarketId, Fixed>();
  for (const [market, levels] of account.levels) {
    const qty = account.positions.get(market)?.qty;
    if (levels.guaranteed && levels.stopLoss !== null && qty !== undefined) out.set(market, premiumOf(state, market, qty, levels.stopLoss, RATES.get(account)?.get(market)));
  }
  return out;
}

/** What the account's guaranteed stops hold back from its free margin: their premiums together. It joins the initial requirement, not the close-out level. */
export function reserveOf(state: MockState, account: AccountState): Fixed {
  let total = 0n;
  for (const premium of premiumsOf(state, account).values()) total += premium;
  for (const market of account.positions.keys()) total += lossOf(state, account, market);
  return total;
}

/**
 * The most a knock-out position in `market` can lose, held back with its premium (`knock_out_position_margin`): its units times the distance from its
 * entry to its level, rounded up; none for any other position. `after` is the position as a fill leaves it, with the level a fill names.
 */
export function lossOf(state: MockState, account: AccountState, market: MarketId, after?: { qty: Fixed; entry: Fixed; level?: Fixed | null }): Fixed {
  if (state.markets.get(market)?.listed.spec.knock_out === undefined) return 0n;
  const held = account.positions.get(market);
  const levels = account.levels.get(market);
  const [qty, entry] = after === undefined ? [held?.qty, held?.entry] : [after.qty, after.entry];
  const level = after?.level ?? (levels?.guaranteed === true ? levels.stopLoss : null);
  return qty === undefined || entry === undefined || level === null || level === undefined ? 0n : mulRounded(absFixed(qty), absFixed(entry - level), "up");
}

/**
 * What the account's guaranteed stops would hold back after a fill that leaves `qtyAfter` units in `market`: each other market's premium
 * as it stands, and this market's on the units left at the stop the order names, else the one held, which a close or a reversal removes.
 */
export function reserveAfter(state: MockState, account: AccountState, market: MarketId, qtyAfter: Fixed, kept: boolean, named: NamedStop | undefined, entryAfter?: Fixed): Fixed {
  let total = 0n;
  for (const [id, premium] of premiumsOf(state, account)) if (id !== market) total += premium;
  for (const id of account.positions.keys()) if (id !== market) total += lossOf(state, account, id);
  const stop = stopAfter(account, market, kept, named);
  if (stop === null || qtyAfter === 0n) return total;
  // A stop the order names is set at its own distance now, so a larger one pays a higher rate than the rate recorded for the one it replaces; one kept as it is keeps its recorded rate.
  const held = account.levels.get(market);
  const unchanged = held?.guaranteed === true && held.stopLoss === stop;
  const reference = state.markets.get(market)?.mid;
  const rate = unchanged || reference === undefined ? RATES.get(account)?.get(market) : (rateFor(state, market, qtyAfter > 0n, stop, reference) ?? undefined);
  const level = named?.guaranteed ?? stop;
  return total + premiumOf(state, market, qtyAfter, stop, rate) + lossOf(state, account, market, { qty: qtyAfter, entry: entryAfter ?? account.positions.get(market)?.entry ?? 0n, level });
}

/** The stop an order names, if it names one: a guaranteed stop's level, or null for an ordinary or trailing stop, which replaces the guarantee held. */
export interface NamedStop {
  guaranteed: Fixed | null;
}

/** The guaranteed stop's level the position in `market` holds after a fill: the order's own, else the one held while the fill keeps the position and names no other stop. */
function stopAfter(account: AccountState, market: MarketId, kept: boolean, named: NamedStop | undefined): Fixed | null {
  if (named !== undefined) return named.guaranteed;
  const held = account.levels.get(market);
  return kept && held?.guaranteed === true ? held.stopLoss : null;
}

/** The cap refusal for a fill that leaves `qtyAfter` units in `market` under the guaranteed stop it keeps or names, at the house's NAV now; null while it adds no notional. */
export function guaranteedCapAfter(state: MockState, account: AccountState, market: MarketId, qtyAfter: Fixed, kept: boolean, named: NamedStop | undefined, nav: Fixed): Reject | null {
  const stop = stopAfter(account, market, kept, named);
  if (stop === null || qtyAfter === 0n) return null;
  const delta = mulRounded(absFixed(qtyAfter), stop, "up") - contributionOf(account, market);
  return delta > 0n ? capRefusal(state, market, delta, nav) : null;
}

/** The notional, in the quote currency, of every account's guaranteed stop in `market`: each position's units at its stop's level. */
export function notionalIn(state: MockState, market: MarketId): Fixed {
  let total = 0n;
  for (const account of state.accounts.values()) total += contributionOf(account, market);
  return total;
}

/** One account's guaranteed notional in `market`, zero without a guaranteed stop. */
export function contributionOf(account: AccountState, market: MarketId): Fixed {
  const levels = account.levels.get(market);
  const qty = account.positions.get(market)?.qty;
  return levels?.guaranteed === true && levels.stopLoss !== null && qty !== undefined ? mulRounded(absFixed(qty), levels.stopLoss, "up") : 0n;
}

/** The refusal of a guaranteed stop that would take the house's worst-case shortfall past its market's or the total cap, with `delta` more notional in `market`, at the house's NAV `nav`. */
export function capRefusal(state: MockState, market: MarketId, delta: Fixed, nav: Fixed): Reject | null {
  const spec = specOf(state, market);
  if (spec === undefined) return { kind: "guaranteed_stop_unavailable", reason: "the market offers no guaranteed stops" };
  const worst = (id: MarketId, notional: Fixed) => mulBpsRounded(notional, state.markets.get(id)?.listed.spec.guaranteed_stop?.gap_budget_bps ?? 0, "up");
  const after = worst(market, notionalIn(state, market) + delta);
  const marketCap = mulBpsRounded(mulBpsRounded(nav, state.markets.get(market)?.listed.spec.house_cap_bps ?? 0, "down"), spec.cap_bps, "down");
  if (after > marketCap) return { kind: "guaranteed_stop_cap", scope: "market" };
  let total = 0n;
  for (const id of state.markets.keys()) total += id === market ? after : worst(id, notionalIn(state, id));
  const totalCap = mulBpsRounded(mulBpsRounded(nav, state.params.totalCapBps, "down"), TOTAL_CAP_BPS, "down");
  return total > totalCap ? { kind: "guaranteed_stop_cap", scope: "total" } : null;
}

/** The multiple the market's stress level widens its guaranteed-stop distances by: its own from V102, else the parameters' size-spread multiple. */
function multipleBps(state: MockState, market: MarketId, spec: GuaranteedStopSpecWire): number {
  const level = state.markets.get(market)?.stress ?? 0;
  return guaranteedMultipleBps(spec, level, state.params.stressLevels[level]?.size_spread_multiplier_bps ?? 10_000) ?? 10_000;
}

/** The market's minimum distance for a guaranteed stop now, widened by its stress level (`guaranteed_min_distance_bps`). */
export function distanceBps(state: MockState, market: MarketId, spec: GuaranteedStopSpecWire): number {
  return guaranteedMinDistanceBps(spec, multipleBps(state, market, spec));
}

/** The refusal of a guaranteed stop `level` lying nearer than the market's distance to `reference`, the closing price of a position that is long when `long`, or beyond its maximum (V102). */
export function tooCloseRefusal(state: MockState, market: MarketId, spec: GuaranteedStopSpecWire, long: boolean, level: Fixed, reference: Fixed): Reject | null {
  const minDistanceBps = distanceBps(state, market, spec);
  if (checkLevel("stop_loss", level, long, reference, minDistanceBps) !== null) return { kind: "guaranteed_stop_too_close", level: fixedToWire(level), min_distance_bps: minDistanceBps, reference: fixedToWire(reference) };
  const max = guaranteedMaxDistanceBps(spec, multipleBps(state, market, spec));
  return max !== null && guaranteedTooFar(long, level, reference, max) ? { kind: "guaranteed_stop_too_far", level: fixedToWire(level), max_distance_bps: max, reference: fixedToWire(reference) } : null;
}
