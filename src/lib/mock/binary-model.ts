/**
 * The mock's pricing of binary options (the engine's V107 `binary::maths`, `binary::ladder`), in whole-number arithmetic:
 * a yes contract's mid is the chance the index settles at or above the strike, the normal distribution's value at the
 * strike's distance from the index in deviations of the bet's life; the quote is the mid with a spread of the larger of
 * the base spread and twice the change a small index move makes, in ticks of 0.1 cent and inside one tick of 0 and 1;
 * and a ladder is strikes half a deviation apart, at round numbers, out to two and a half deviations either side.
 *
 * The mock keeps the engine's shape and drops its refinements: the distance is linear in the index rather than
 * logarithmic, the volatility is one level for every life (no ratio by life or hour of the day), and the floor that keeps
 * a mid from 0 and 1 is a flat cent rather than the engine's tail tables.
 */

import { SCALE, type Fixed } from "../fixed";

/** A year, in milliseconds, as volatility levels are quoted a year. */
const YEAR_MS = 31_536_000_000n;
const MICRO = 1_000_000n;
/** The normal distribution's value at 0 to 4 in steps of 0.05, in millionths. */
const NORMAL: readonly bigint[] = [
  500000n, 519939n, 539828n, 559618n, 579260n, 598706n, 617911n, 636831n, 655422n, 673645n, 691462n, 708840n, 725747n, 742154n,
  758036n, 773373n, 788145n, 802337n, 815940n, 828944n, 841345n, 853141n, 864334n, 874928n, 884930n, 894350n, 903200n, 911492n,
  919243n, 926471n, 933193n, 939429n, 945201n, 950529n, 955435n, 959941n, 964070n, 967843n, 971283n, 974412n, 977250n, 979818n,
  982136n, 984222n, 986097n, 987776n, 989276n, 990613n, 991802n, 992857n, 993790n, 994614n, 995339n, 995975n, 996533n, 997020n,
  997445n, 997814n, 998134n, 998411n, 998650n, 998856n, 999032n, 999184n, 999313n, 999423n, 999517n, 999596n, 999663n, 999720n,
  999767n, 999807n, 999841n, 999869n, 999892n, 999912n, 999928n, 999941n, 999952n, 999961n, 999968n,
];
const NORMAL_STEP = 50_000n;
/** How far a mid is kept from 0 and from 1: one cent. */
const MID_FLOOR: Fixed = SCALE / 100n;
/** The round numbers a strike step is taken from, in tenths, as the engine's `strike_steps_tenths`. */
const STEP_TENTHS = [10n, 20n, 25n, 50n] as const;

/** An expiry's pricing terms, the engine's production genesis's (`config/production-genesis.toml`). */
export interface QuoteTerms {
  /** The index move a quote's spread is twice the price change of, in tenths of a bp. */
  lagMoveTenthBps: number;
  baseSpread: Fixed;
  /** A quote whose spread would pass this takes no order. */
  maxSpread: Fixed;
  tick: Fixed;
}

/** A strike's yes prices. */
export interface YesQuote {
  bid: Fixed;
  ask: Fixed;
  mid: Fixed;
}

/**
 * `⌊√n⌋`.
 * Error cases:
 * - `n` is negative; every caller passes a length of time or a product of positive figures
 */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error(`isqrt of a negative number: ${n}`);
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/**
 * The table's point `index`.
 * Error cases:
 * - an index past the table; `normalMicros` reads no further than its last point
 */
function normalPoint(index: bigint): bigint {
  const value = NORMAL[Number(index)];
  if (value === undefined) throw new Error(`the normal table has no point ${index}`);
  return value;
}

/** The normal distribution's value at `z` millionths, in millionths, read from the table with straight lines between its points and flat past its end. */
export function normalMicros(z: bigint): bigint {
  const distance = z < 0n ? -z : z;
  const at = distance / NORMAL_STEP;
  const last = BigInt(NORMAL.length - 1);
  const value = at >= last ? normalPoint(last) : normalPoint(at) + ((normalPoint(at + 1n) - normalPoint(at)) * (distance - at * NORMAL_STEP)) / NORMAL_STEP;
  return z < 0n ? MICRO - value : value;
}

/** How far the index moves in one deviation over `lifeMs` at `levelBps` a year: the index times the level times the root of the life in years. */
export function deviationOf(spot: Fixed, levelBps: number, lifeMs: number): Fixed {
  const rootMicros = isqrt((BigInt(Math.max(lifeMs, 0)) * MICRO * MICRO) / YEAR_MS);
  return (spot * BigInt(levelBps) * rootMicros) / (10_000n * MICRO);
}

/** The yes mid: the chance the index, now `spot`, settles at or above `strike`, kept a cent from 0 and from 1; null with no time or deviation left. */
export function yesMid(spot: Fixed, strike: Fixed, levelBps: number, lifeMs: number): Fixed | null {
  const deviation = deviationOf(spot, levelBps, lifeMs);
  if (deviation <= 0n) return null;
  const chance = normalMicros(((spot - strike) * MICRO) / deviation) * (SCALE / MICRO);
  return chance < MID_FLOOR ? MID_FLOOR : chance > SCALE - MID_FLOOR ? SCALE - MID_FLOOR : chance;
}

/** The strike's yes quote, or null when it cannot be priced: no life left, or a spread past the expiry's largest. */
export function yesQuote(spot: Fixed, strike: Fixed, levelBps: number, lifeMs: number, terms: QuoteTerms): YesQuote | null {
  const mid = yesMid(spot, strike, levelBps, lifeMs);
  const moved = yesMid(spot + (spot * BigInt(terms.lagMoveTenthBps)) / 100_000n, strike, levelBps, lifeMs);
  if (mid === null || moved === null) return null;
  const lag = moved > mid ? moved - mid : mid - moved;
  const spread = 2n * lag > terms.baseSpread ? 2n * lag : terms.baseSpread;
  if (spread > terms.maxSpread) return null;
  const { tick } = terms;
  // The ask rounds up to the tick and the bid down, each kept within one tick of 0 and 1, as the engine's `ExpiryPricing::quote`.
  const ask = ((2n * mid + spread + 2n * tick - 1n) / (2n * tick)) * tick;
  const bid = ((2n * mid - spread) / (2n * tick)) * tick;
  const clamp = (price: Fixed) => (price < tick ? tick : price > SCALE - tick ? SCALE - tick : price);
  return { bid: clamp(bid), ask: clamp(ask), mid };
}

/** The round step nearest `spacing` in proportion: one of 1, 2, 2.5 and 5 times a power of ten dollars. */
export function roundStep(spacing: Fixed): Fixed {
  let best: Fixed = SCALE;
  let bestRatio: bigint | null = null;
  for (let power = 10n ** 7n; power >= 1n; power /= 10n) {
    for (const tenths of STEP_TENTHS) {
      const step = (tenths * power * SCALE) / 10n;
      // How far apart in proportion: the larger of the two ratios, in billionths.
      const ratio = step > spacing ? (step * SCALE) / spacing : (spacing * SCALE) / step;
      if (bestRatio === null || ratio < bestRatio) [best, bestRatio] = [step, ratio];
    }
  }
  return best;
}

/** The strikes `step` apart around `spot`, shifted by `offset`, out to `reach` either side. */
export function gridStrikes(spot: Fixed, step: Fixed, offset: Fixed, reach: Fixed): Fixed[] {
  const rungs = reach / step;
  const centre = ((spot - offset + step / 2n) / step) * step + offset;
  const strikes: Fixed[] = [];
  for (let rung = -rungs; rung <= rungs; rung += 1n) {
    const strike = centre + rung * step;
    if (strike > 0n) strikes.push(strike);
  }
  return strikes;
}
