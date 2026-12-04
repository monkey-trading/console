/**
 * Take-profit and stop-loss levels on a position, as the engine's V79 holds them (`engine_core::levels`):
 * which side of its reference price a level must lie on and how far (`Engine::check_level_distances`),
 * the levels a change sets anew or moves (`PositionLevels::moved_from`), which a request checks alone,
 * and what a level would realise; from V96 a trailing stop in place of the stop loss, as `engine_core::levels::trail` holds it, and from V97
 * a guaranteed stop loss (`engine_core::guaranteed_stop`).
 */

import type { LevelKind, PositionLevelsWire } from "./engine/level-types";
import type { GuaranteedStopSpecWire, MarketView } from "./engine/types";
import { spokenRate } from "./fee-words";
import { absFixed, fixedFromInt, fixedToWire, formatFixedPlaces, parseFixed, SCALE, type Fixed } from "./fixed";
import { mulBpsRounded, mulRounded, mulTenthBpsRounded } from "./fixed-rounding";

/** A position's take profit and stop loss, either absent, or a trailing stop's distance in bps in place of the stop loss: a position holds a stop loss or a trailing stop, never both. */
export interface Levels {
  takeProfit: Fixed | null;
  stopLoss: Fixed | null;
  trailBps: number | null;
  /** Whether the stop loss is guaranteed (from V97); never with a trailing stop or without a stop loss. */
  guaranteed: boolean;
}

export const NO_LEVELS: Levels = { takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false };

/** The largest price the engine accepts as input (`Fixed::MAX_INPUT`). */
export const MAX_INPUT = fixedFromInt(1_000_000_000);

/** Why a level is refused against its reference: on the other side of it, or on its side but closer than the market's minimum distance. `bound` is the nearest level the engine accepts. */
export interface LevelRefusal {
  kind: LevelKind;
  why: "wrong_side" | "too_close";
  level: Fixed;
  bound: Fixed;
  reference: Fixed;
  minDistanceBps: number;
}

/** The protocol version from which a position takes a take profit and stop loss (V79). */
export const LEVELS_PROTOCOL = 79;

/** The minimum level distance the market's listing names, in bps, or null for a listing that names none, as a node that predates V79 lists it. */
export function minLevelDistance(view: MarketView): number | null {
  const bps = view.min_level_distance_bps;
  return bps !== undefined && Number.isSafeInteger(bps) && bps > 0 ? bps : null;
}

/**
 * The market's minimum level distance while the node runs `protocolVersion` V79 or later, when alone it takes levels: a listing
 * may name a distance before V79 for its activation to take up (`check_level_distance_listing`), while the node refuses every
 * order and request naming levels until then. Null before V79, before the version is read, and for a listing that names none.
 */
export function offeredLevelDistance(view: MarketView, protocolVersion: number | null): number | null {
  return protocolVersion !== null && protocolVersion >= LEVELS_PROTOCOL ? minLevelDistance(view) : null;
}

/** The protocol version from which a stop loss may be a trailing stop (V96). */
export const TRAILS_PROTOCOL = 96;

/** The widest a trailing stop may be, in bps of the best price (`MAX_TRAIL_BPS`). */
export const MAX_TRAIL_BPS = 5_000;

/** Whether the node takes a trailing stop in place of a stop loss in this market: it runs `protocolVersion` V96 or later and the market takes levels. */
export function offeredTrails(view: MarketView, protocolVersion: number | null): boolean {
  return protocolVersion !== null && protocolVersion >= TRAILS_PROTOCOL && offeredLevelDistance(view, protocolVersion) !== null;
}

/** The protocol version from which a stop loss may be guaranteed (V97). */
export const GUARANTEED_PROTOCOL = 97;

/** The protocol version from which a guaranteed stop has a maximum distance, class stress multiples and a premium that rises with distance (V102). */
export const GUARANTEED_DISTANCES_PROTOCOL = 102;

/** The market's guaranteed-stop terms while the node runs V97 or later and the market takes levels; null where it offers none. Before V102 the terms carry none of the V102 fields, which the engine ignores there. */
export function guaranteedSpecOf(view: MarketView, protocolVersion: number | null): GuaranteedStopSpecWire | null {
  const spec = view.guaranteed_stop;
  if (spec === undefined || protocolVersion === null || protocolVersion < GUARANTEED_PROTOCOL || offeredLevelDistance(view, protocolVersion) === null) return null;
  if (![spec.premium_tenth_bps, spec.min_distance_bps].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  if (protocolVersion >= GUARANTEED_DISTANCES_PROTOCOL) return spec;
  return { premium_tenth_bps: spec.premium_tenth_bps, min_distance_bps: spec.min_distance_bps, gap_budget_bps: spec.gap_budget_bps, cap_bps: spec.cap_bps };
}

/** The multiple, in bps of one, that stress level `level` widens the market's guaranteed-stop distances by: the listing's own from V102 where it names them (level 0 is once, a level above 2 takes level 2), else the stress table's size-spread multiple, null while that is not current (`guaranteed_stress_multiple_bps`). */
export function guaranteedMultipleBps(spec: GuaranteedStopSpecWire, level: number, tableBps: number | null): number | null {
  const own = spec.stress_multiples;
  return own === undefined ? tableBps : level <= 0 ? 10_000 : level === 1 ? own.level_1_bps : own.level_2_bps;
}

/** How far from its closing price a guaranteed stop must lie now, in bps: the listing's distance, or where larger the stress level's multiple of it, rounded up (`guaranteed_min_distance_bps`). */
export function guaranteedMinDistanceBps(spec: GuaranteedStopSpecWire, multiplierBps: number): number {
  return widened(spec.min_distance_bps, multiplierBps);
}

/** How far a guaranteed stop may lie now, in bps, from V102 where the listing names a maximum, widened by the stress level as the minimum is (`guaranteed_max_distance_bps`); null where it has none. */
export function guaranteedMaxDistanceBps(spec: GuaranteedStopSpecWire, multiplierBps: number): number | null {
  return spec.max_distance_bps === undefined ? null : widened(spec.max_distance_bps, multiplierBps);
}

const widened = (bps: number, multiplierBps: number): number => Math.max(bps, Math.ceil((bps * Math.max(multiplierBps, 0)) / 10_000));

/** The most the premium rate may be, in tenths of a bp: 10% of the position's value. */
const MAX_PREMIUM_TENTH_BPS = 10_000;

/** A stop's distance past `reference` in whole bps of it, rounded up, as the engine measures it; a level on the wrong side is at none. */
function distanceBps(long: boolean, level: Fixed, reference: Fixed): number {
  const past = long ? reference - level : level - reference;
  if (past <= 0n || reference <= 0n) return 0;
  const ratio = (past * SCALE + reference - 1n) / reference;
  return Number((ratio * 10_000n + SCALE - 1n) / SCALE);
}

/** How far from `reference` a guaranteed stop may reach at most `maxBps`: the distance rounded up, as the minimum is (`check_guaranteed_max_distance`), so a market whose two are equal offers the stop at that distance. */
export const guaranteedReach = (reference: Fixed, maxBps: number): Fixed => mulBpsRounded(reference, maxBps, "up");

/** Whether a stop at `level` lies further than `maxBps` from `reference`, the closing price of a position that is long when `long`. */
export const guaranteedTooFar = (long: boolean, level: Fixed, reference: Fixed, maxBps: number): boolean => (long ? level < reference - guaranteedReach(reference, maxBps) : level > reference + guaranteedReach(reference, maxBps));

/** How far beyond `reference` a stop at `level` lies, in whole bps rounded up: what the engine compares with the maximum and prices the premium by. */
export const guaranteedDistanceBps = distanceBps;

/**
 * The premium rate, in tenths of a bp, a guaranteed stop at `level` would pay when set now (`guaranteed_rate_tenth_bps`): the listing's rate, and from
 * V102 where it names a slope, that much more for each bp beyond the minimum distance at the stress level, rounded up, at most 10% of the position.
 */
export function guaranteedRateTenthBps(spec: GuaranteedStopSpecWire, long: boolean, level: Fixed, reference: Fixed, minDistanceBps: number): number {
  if (spec.premium_slope_milli === undefined) return spec.premium_tenth_bps;
  const extra = Math.max(distanceBps(long, level, reference) - minDistanceBps, 0);
  return Math.min(spec.premium_tenth_bps + Math.ceil((spec.premium_slope_milli * extra) / 1_000), MAX_PREMIUM_TENTH_BPS);
}

/** The premium of a guaranteed stop at `level` on `qty` units, in USD rounded up: `rateTenthBps` (the listing's rate by default) on the position's value at the level (`guaranteed_premium`). */
export function guaranteedPremium(qty: Fixed, level: Fixed, spec: GuaranteedStopSpecWire, toUsdUp: (amount: Fixed) => Fixed, rateTenthBps: number = spec.premium_tenth_bps): Fixed {
  return mulTenthBpsRounded(toUsdUp(mulRounded(absFixed(qty), level, "up")), rateTenthBps, "up");
}

/** The levels the account read gives a position, a malformed one read as absent. */
export function decodeLevels(wire: PositionLevelsWire | undefined): Levels {
  const read = (text: string | undefined) => (text === undefined ? null : parseFixed(text));
  const bps = wire?.trail_bps;
  const stopLoss = read(wire?.stop_loss);
  return { takeProfit: read(wire?.take_profit), stopLoss, trailBps: bps !== undefined && Number.isSafeInteger(bps) && bps > 0 ? bps : null, guaranteed: wire?.guaranteed_stop === true && stopLoss !== null };
}

/** The level a position's trailing stop stands at now, from the account read; null while it holds none or the read is malformed. */
export function decodeTrailingStop(wire: PositionLevelsWire | undefined): Fixed | null {
  return wire?.trailing_stop === undefined ? null : parseFixed(wire.trailing_stop);
}

/** Levels in their wire form, each left out while unset, as a request names them and the account read lists them. */
export function levelsWire(levels: Levels): PositionLevelsWire {
  return {
    ...(levels.takeProfit === null ? {} : { take_profit: fixedToWire(levels.takeProfit) }),
    ...(levels.stopLoss === null ? {} : { stop_loss: fixedToWire(levels.stopLoss) }),
    ...(levels.trailBps === null ? {} : { trail_bps: levels.trailBps }),
    ...(levels.guaranteed && levels.stopLoss !== null ? { guaranteed_stop: true } : {}),
  };
}

/** The level of `kind`. */
export function levelOf(levels: Levels, kind: LevelKind): Fixed | null {
  return kind === "take_profit" ? levels.takeProfit : levels.stopLoss;
}

/** Whether no level is set. */
export function noLevels(levels: Levels): boolean {
  return levels.takeProfit === null && levels.stopLoss === null && levels.trailBps === null;
}

/** Whether a level of `kind` lies above its reference: a long position's take profit and a short position's stop loss. */
export function levelAbove(kind: LevelKind, long: boolean): boolean {
  return (kind === "take_profit") === long;
}

/** The levels in `next` that `held` does not already hold, which are the only ones a change checks, as the engine's `moved_from` reads them; a trailing stop of the distance held is not moved, and a stop loss that becomes guaranteed is checked as one moved. */
export function movedLevels(next: Levels, held: Levels): Levels {
  const stopMoved = next.stopLoss !== held.stopLoss || (next.guaranteed && !held.guaranteed);
  return {
    takeProfit: next.takeProfit !== held.takeProfit ? next.takeProfit : null,
    stopLoss: stopMoved ? next.stopLoss : null,
    trailBps: next.trailBps !== held.trailBps ? next.trailBps : null,
    guaranteed: stopMoved && next.guaranteed,
  };
}

/**
 * Checks a level of `kind` on a long position (`long`) or a short one against `reference`, as the engine
 * does: at least `minDistanceBps` of the reference, rounded up, beyond it on its own side. Null when it lies there.
 */
export function checkLevel(kind: LevelKind, level: Fixed, long: boolean, reference: Fixed, minDistanceBps: number): LevelRefusal | null {
  const distance = mulBpsRounded(reference, minDistanceBps, "up");
  const above = levelAbove(kind, long);
  const bound = above ? reference + distance : reference - distance;
  if (above ? level >= bound : level <= bound) return null;
  const wrongSide = above ? level < reference : level > reference;
  return { kind, why: wrongSide ? "wrong_side" : "too_close", level, bound, reference, minDistanceBps };
}

/** Checks each level `levels` names, the take profit first, returning the first refusal or null. */
export function checkLevels(levels: Levels, long: boolean, reference: Fixed, minDistanceBps: number): LevelRefusal | null {
  const pairs: [LevelKind, Fixed | null][] = [["take_profit", levels.takeProfit], ["stop_loss", levels.stopLoss]];
  for (const [kind, level] of pairs) {
    const refused = level === null ? null : checkLevel(kind, level, long, reference, minDistanceBps);
    if (refused !== null) return refused;
  }
  return null;
}

/** A trailing distance in bps as its field holds it, in percent with no trailing zeros: `150` is `1.5`. */
export const trailText = (bps: number): string => spokenRate(bps).slice(0, -1);

/** The stop a trailing stop of `bps` stands at when the best index price since it was set is `best`: that far below it for a long position, above it for a short one, the distance rounded up (`stop_at`). */
export function trailStopAt(long: boolean, best: Fixed, bps: number): Fixed {
  const distance = mulBpsRounded(best, bps, "up");
  return long ? best - distance : best + distance;
}

/** The first stop a trailing stop of `bps` has when set at `mid`, checked as a stop loss against `reference`, and the refusal when it lies too close (`check_trail`); null when it is accepted. */
export function checkTrailStart(bps: number, long: boolean, mid: Fixed, reference: Fixed, minDistanceBps: number): { first: Fixed; refusal: LevelRefusal | null } {
  const first = trailStopAt(long, mid, bps);
  return { first, refusal: first <= 0n || first > MAX_INPUT ? { kind: "stop_loss", why: "too_close", level: first, bound: first, reference, minDistanceBps } : checkLevel("stop_loss", first, long, reference, minDistanceBps) };
}

/** The smallest distance in whole basis points, within the market's limits, whose first stop at `mid` is accepted against `reference`; null when none is. */
export function nearestTrail(long: boolean, mid: Fixed, reference: Fixed, minDistanceBps: number): number | null {
  for (let bps = Math.max(minDistanceBps, 1); bps <= MAX_TRAIL_BPS; bps += 1) {
    if (checkTrailStart(bps, long, mid, reference, minDistanceBps).refusal === null) return bps;
  }
  return null;
}

/** What a trailing distance's field holds: nothing, a distance, or text it refuses with the reason. */
export type TrailInput = { kind: "empty" } | { kind: "trail"; bps: number } | { kind: "refused"; message: string };

/** Reads a trailing distance's field as a percentage typed exactly: digits and one decimal point, above zero, with at most two decimal places, the basis point being the engine's unit. */
export function parseTrail(text: string): TrailInput {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  const match = /^(\d{1,5})(?:\.(\d*))?$/.exec(trimmed);
  if (match === null || match[2] === "") return { kind: "refused", message: "Enter the trailing distance as a percentage in digits, such as 1.5." };
  const [, whole = "0", fraction = ""] = match;
  if (fraction.length > 2) return { kind: "refused", message: "Enter the trailing distance with at most two decimal places, such as 1.25." };
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps === 0) return { kind: "refused", message: "Enter a trailing distance above zero." };
  return { kind: "trail", bps };
}

/** What a level's field holds: nothing, a level, or text it refuses with the reason. */
export type LevelInput = { kind: "empty" } | { kind: "level"; level: Fixed } | { kind: "refused"; message: string };

/** Reads a level's field as the price typed, exactly: digits and one decimal point, above zero and within the engine's input range. */
export function parseLevel(text: string, name: string): LevelInput {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  const level = parseFixed(trimmed);
  if (level === null) return { kind: "refused", message: `Enter the ${name} in digits, such as 61250.50.` };
  if (level <= 0n) return { kind: "refused", message: `Enter a ${name} above zero.` };
  if (level > MAX_INPUT) return { kind: "refused", message: `The ${name} is above the highest price the server accepts.` };
  return { kind: "level", level };
}

/** A level at the market's places, with any finer digits it was set with kept, so it is never shown as another price. */
export function formatLevel(level: Fixed, places: number): string {
  const full = formatFixedPlaces(level, 9).replace(/0+$/, "");
  const decimals = full.length - full.indexOf(".") - 1;
  return formatFixedPlaces(level, Math.max(places, decimals));
}

/**
 * What closing `qty` units of a long (`long`) or short position opened at `entry` would realise at
 * `level`, before the profit fee, in USD: rounded down as the engine books a close.
 */
export function resultAtLevel(long: boolean, entry: Fixed, qty: Fixed, level: Fixed, toUsdDown: (amount: Fixed) => Fixed): Fixed {
  const move = long ? level - entry : entry - level;
  return toUsdDown(mulRounded(move, absFixed(qty), "down"));
}
