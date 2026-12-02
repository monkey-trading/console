/**
 * The mock's guaranteed stops, as the engine's V97 holds them (`engine_core::guaranteed_stop`): a market's listing names the terms, a
 * stop loss may be flagged guaranteed, its premium on the position as it stands is held back in the initial requirement, the house
 * caps the worst-case shortfall of the stops it carries, and a stop that fires closes the position at exactly its level.
 */

import type { GuaranteedStopSpecWire, MarketId, Reject } from "../engine/types";
import { absFixed, fixedToWire, type Fixed } from "../fixed";
import { mulBpsRounded, mulRounded } from "../fixed-rounding";
import { guaranteedMinDistanceBps, guaranteedPremium, checkLevel } from "../levels";
import type { AccountState, MockState } from "./state";

/** The share of the house's total cap its guaranteed stops' worst-case shortfall may reach, as the engine's dev genesis labels it. */
const TOTAL_CAP_BPS = 1_000;

/** The market's guaranteed-stop terms, or undefined for a market that offers none. */
export const specOf = (state: MockState, market: MarketId): GuaranteedStopSpecWire | undefined => state.markets.get(market)?.listed.spec.guaranteed_stop;

/** The premium a guaranteed stop at `level` would charge on `qty` units, in USD rounded up; the mock's markets all quote in USD. */
export function premiumOf(state: MockState, market: MarketId, qty: Fixed, level: Fixed): Fixed {
  const spec = specOf(state, market);
  return spec === undefined ? 0n : guaranteedPremium(qty, level, spec, (amount) => amount);
}

/** The premium each of the account's guaranteed stops would charge now on its position, by market. */
export function premiumsOf(state: MockState, account: AccountState): Map<MarketId, Fixed> {
  const out = new Map<MarketId, Fixed>();
  for (const [market, levels] of account.levels) {
    const qty = account.positions.get(market)?.qty;
    if (levels.guaranteed && levels.stopLoss !== null && qty !== undefined) out.set(market, premiumOf(state, market, qty, levels.stopLoss));
  }
  return out;
}

/** What the account's guaranteed stops hold back from its free margin: their premiums together. It joins the initial requirement, not the close-out level. */
export function reserveOf(state: MockState, account: AccountState): Fixed {
  let total = 0n;
  for (const premium of premiumsOf(state, account).values()) total += premium;
  return total;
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

/** The market's minimum distance for a guaranteed stop now, widened by its stress level (`guaranteed_min_distance_bps`). */
export function distanceBps(state: MockState, market: MarketId, spec: GuaranteedStopSpecWire): number {
  const level = state.markets.get(market)?.stress ?? 0;
  return guaranteedMinDistanceBps(spec, state.params.stressLevels[level]?.size_spread_multiplier_bps ?? 10_000);
}

/** The refusal of a guaranteed stop `level` lying nearer than the market's distance to `reference`, the closing price of a position that is long when `long`. */
export function tooCloseRefusal(state: MockState, market: MarketId, spec: GuaranteedStopSpecWire, long: boolean, level: Fixed, reference: Fixed): Reject | null {
  const minDistanceBps = distanceBps(state, market, spec);
  if (checkLevel("stop_loss", level, long, reference, minDistanceBps) === null) return null;
  return { kind: "guaranteed_stop_too_close", level: fixedToWire(level), min_distance_bps: minDistanceBps, reference: fixedToWire(reference) };
}

/** Whether a guaranteed stop at `level` lies further from the closing price than the one held at `held`, for a position that is long when `long`. */
export const movesFurther = (long: boolean, held: Fixed, level: Fixed): boolean => (long ? level < held : level > held);
