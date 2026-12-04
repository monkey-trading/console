/**
 * What the deal ticket and the position editor check of a take profit and stop loss before anything is
 * signed, as the engine's V79 checks them once the request reaches it (`levels/request.rs`): each level
 * a valid price, each one set anew or moved at least the market's minimum distance beyond its reference
 * on its own side, a first pair of levels on a position with a working order slot free, and, on the
 * ticket, an order that leaves a position on its side for them to protect. With each, what the level
 * would realise before the profit fee. From V96 the stop loss may be a trailing stop (`levels/trail.rs`): a distance within the
 * market's limits, whose first stop, measured from the market price, lies as far beyond the closing price as a stop loss must. From V97 the stop
 * loss may be guaranteed (`guarantee-check.ts`).
 */

import type { LevelKind, Side } from "./engine/types";
import { absFixed, minFixed, type Fixed } from "./fixed";
import { describeLevelRefusal, describeTrailBounds, describeTrailRefusal, EDITOR_LEVELS_NOTE, levelSlotProblem, REDUCING_ORDER_LEVELS, TICKET_LEVELS_NOTES, TRAIL_RESTING_NOTE, trailStartWords, type EstimateBasis, type LevelBasis } from "./level-words";
import { checkGuarantee, movedFurther, type GuaranteeTerms } from "./guarantee-check";
import { formatMark } from "./price-format";
import { checkLevel, checkTrailStart, levelOf, MAX_TRAIL_BPS, minLevelDistance, movedLevels, nearestTrail, NO_LEVELS, noLevels, parseLevel, parseTrail, resultAtLevel, type LevelInput, type Levels, type TrailInput } from "./levels";
import type { MarketModel } from "./models";
import type { TicketLimits } from "./tier-view";

/** What the stop field holds: a stop loss price, or from V96 a trailing stop's distance. */
export type StopMode = "price" | "trail";

/** The text typed in the fields: the take profit, and the stop as a price or, in `stopMode` "trail", as a distance in percent; each stop's text is kept while the other is chosen. */
export interface LevelFields {
  takeProfit: string;
  stopLoss: string;
  trail: string;
  stopMode: StopMode;
  /** Whether the stop loss price is guaranteed (from V97); ignored with a trailing stop or where the market offers none. */
  guaranteed: boolean;
}

export const EMPTY_FIELDS: LevelFields = { takeProfit: "", stopLoss: "", trail: "", stopMode: "price", guaranteed: false };

/** What the checks found. */
export interface LevelCheck {
  /** Each field's problem, shown under it; null while it has none. */
  problems: Record<LevelKind, string | null>;
  /** A problem with the levels together: an order that leaves nothing for them to protect, no working order slot free, or no price to measure them from. */
  general: string | null;
  /** What each level would realise before the profit fee, in USD; null with no level or no price to estimate from. */
  estimates: Record<LevelKind, Fixed | null>;
  /** What the estimates cover: the size the order opens, or the whole position. */
  estimatedOn: EstimateBasis;
  /** What a trailing stop named does: where it would start, from the market price now, or for a working order that it starts at the order's execution; null with none named or measured. */
  trailNote: string | null;
  /** Whether the market offers a guaranteed stop here, which the stop's choice and notes depend on. */
  guarantee: boolean;
  /** What the premium of a guaranteed stop named would be, and that it is held back; null with none named or no price. */
  guaranteeNote: string | null;
  /** From V102, the distances a guaranteed stop may lie at, said under the stop field while the stop is guaranteed; null otherwise. */
  guaranteeRange: string | null;
  /** The levels to send, as typed. */
  named: Levels;
  /** What the levels do to the position the order leaves, by what the order does to the position held; null with none held. */
  note: string | null;
  /** Whether anything above stops the request being signed. */
  blocked: boolean;
}

const KINDS: readonly LevelKind[] = ["take_profit", "stop_loss"];

/** What the fields hold, each as typed: the stop is read in the mode chosen, and a trailing stop only where the server takes one. */
interface Inputs {
  levels: Record<LevelKind, LevelInput>;
  trail: TrailInput;
  /** Whether a guaranteed stop is named: chosen, offered, and with a stop loss price to guarantee. */
  guaranteed: boolean;
}

function readFields(fields: LevelFields, trails: boolean, guarantee: boolean): Inputs {
  const trailing = trails && fields.stopMode === "trail";
  const stop: LevelInput = trailing ? { kind: "empty" } : parseLevel(fields.stopLoss, "stop loss");
  return {
    levels: { take_profit: parseLevel(fields.takeProfit, "take profit"), stop_loss: stop },
    trail: trailing ? parseTrail(fields.trail) : { kind: "empty" },
    guaranteed: guarantee && fields.guaranteed && stop.kind === "level",
  };
}

/** What the inputs, the reference and the estimate's terms say, for either surface. */
interface Draft {
  market: MarketModel;
  minBps: number;
  inputs: Inputs;
  /** The market price a trailing stop's first stop is measured from, and whether the stop starts at the order's execution instead; null with no price. */
  mid: Fixed | null;
  atExecution: boolean;
  /** Whether only a trail set anew or moved is checked, as a request for a position does, and not each one named, as an order does. */
  onlyMoved: boolean;
  long: boolean;
  /** The levels the engine measures: those set anew or moved. */
  measured: Levels;
  reference: Fixed | null;
  basis: LevelBasis;
  /** Where the closing price may be capped nearer the mark: the mark, which a take profit is measured from instead. */
  capped: Fixed | null;
  general: string | null;
  note: string | null;
  estimatedOn: EstimateBasis;
  /** The estimate's entry and size; null with nothing to estimate from. */
  entry: Fixed | null;
  size: Fixed;
  toUsdDown: ((amount: Fixed) => Fixed) | null;
  /** What a guaranteed stop is offered at, the levels the position holds, the units its premium is charged on, and whether its market cannot be measured because it is shut. */
  guarantee: GuaranteeTerms | null;
  held: Levels;
  positionQty: Fixed;
  /** The level of the guaranteed stop an order that names no stop keeps through the position it leaves; null otherwise. */
  inherited: Fixed | null;
  shut: boolean;
  /** Whether the stop loss is left unmeasured: a guaranteed stop moved further away while its market cannot trade, which the engine accepts with no price. */
  skipStop: boolean;
}

/** The levels the inputs name, a refused input read as none. */
function namedOf(inputs: Inputs): Levels {
  const level = (input: LevelInput) => (input.kind === "level" ? input.level : null);
  return { takeProfit: level(inputs.levels.take_profit), stopLoss: level(inputs.levels.stop_loss), trailBps: inputs.trail.kind === "trail" ? inputs.trail.bps : null, guaranteed: inputs.guaranteed };
}

/** A trailing distance's problem, if any, and where its stop would start: its limits first, then, for a stop set anew or moved, the first stop measured from the market price against the closing price. */
function checkedTrail(draft: Draft): { problem: string | null; start: Fixed | null } {
  const input = draft.inputs.trail;
  if (input.kind === "empty") return { problem: null, start: null };
  if (input.kind === "refused") return { problem: input.message, start: null };
  const bps = input.bps;
  // A position request checks only a trail set anew or moved, so a rise in the market's minimum leaves a held one be; an order checks every trail it names.
  if (draft.measured.trailBps === null && draft.onlyMoved) return { problem: null, start: null };
  if (bps < draft.minBps || bps > MAX_TRAIL_BPS) return { problem: describeTrailBounds(draft.minBps), start: null };
  // A working order's stop starts at its execution, and the first stop of one held unchanged is not measured again.
  if (draft.atExecution || draft.measured.trailBps === null || draft.mid === null) return { problem: null, start: null };
  const { first, refusal } = checkTrailStart(bps, draft.long, draft.mid, draft.reference ?? draft.mid, draft.minBps);
  if (draft.reference === null || refusal === null) return { problem: null, start: first };
  return { problem: describeTrailRefusal(refusal, bps, draft.long, draft.market.places, nearestTrail(draft.long, draft.mid, draft.reference, draft.minBps)), start: null };
}

function checked(draft: Draft): LevelCheck {
  const named = namedOf(draft.inputs);
  const problems: Record<LevelKind, string | null> = { take_profit: null, stop_loss: null };
  const estimates: Record<LevelKind, Fixed | null> = { take_profit: null, stop_loss: null };
  const trail = checkedTrail(draft);
  problems.stop_loss = trail.problem;
  const guarantee = checkGuarantee({ terms: draft.guarantee, level: named.guaranteed ? named.stopLoss : null, measured: draft.measured, held: draft.held, long: draft.long, reference: draft.shut ? null : draft.reference, shut: draft.shut, qty: draft.positionQty, inherited: draft.inherited, places: draft.market.places });
  problems.stop_loss ??= guarantee.problem;
  for (const kind of KINDS) {
    const input = draft.inputs.levels[kind];
    if (input.kind === "refused") problems[kind] = input.message;
    const measured = levelOf(draft.measured, kind);
    // A cap can only bring the closing price nearer the mark, which leaves a stop loss measured from the uncapped price on the safe side and a take profit not.
    const fromMark = kind === "take_profit" && draft.capped !== null;
    const reference = fromMark ? draft.capped : draft.reference;
    const refusal = measured === null || reference === null || (kind === "stop_loss" && draft.skipStop) ? null : checkLevel(kind, measured, draft.long, reference, draft.minBps);
    if (refusal !== null) problems[kind] = describeLevelRefusal(refusal, draft.long, draft.market.places, fromMark ? "mark" : draft.basis);
    const level = levelOf(named, kind);
    if (level !== null && draft.entry !== null && draft.toUsdDown !== null && draft.size > 0n) estimates[kind] = resultAtLevel(draft.long, draft.entry, draft.size, level, draft.toUsdDown);
  }
  // While the market cannot trade, the engine refuses a guarantee for that before it measures any distance.
  if (draft.shut && guarantee.problem !== null) problems.stop_loss = guarantee.problem;
  const blocked = draft.general !== null || KINDS.some((kind) => problems[kind] !== null);
  return { problems, general: draft.general, estimates, estimatedOn: draft.estimatedOn, trailNote: trail.start === null ? (draft.atExecution && named.trailBps !== null && trail.problem === null ? TRAIL_RESTING_NOTE : null) : trailStartWords(formatMark(trail.start, draft.market.places)), guarantee: draft.guarantee !== null, guaranteeNote: guarantee.note, guaranteeRange: guarantee.range, named, blocked, note: draft.note };
}

/** What the deal ticket holds of an order. */
export interface TicketLevelsInput {
  market: MarketModel;
  side: Side;
  qty: Fixed;
  /** A limit or stop order, whose levels wait with it and are measured from its own price. */
  resting: boolean;
  /** A working order's trigger price, or the price a market order is sent at: the estimate's entry. */
  price: Fixed | null;
  /** The account's signed position in the market now, and its levels. */
  held: Fixed;
  heldLevels: Levels;
  /** A market order's reference: what closing the whole position it leaves would fill at; null for a working order or with no price. */
  closing: Fixed | null;
  /** The mark, where that closing price may be capped nearer it (`closingExact`); null where it is the engine's. */
  capped: Fixed | null;
  /** Why a market order's closing price cannot be worked out, such as trading terms not yet read; it stops a new or moved level. Null otherwise. */
  unmeasured: string | null;
  limits: TicketLimits | null;
  /** Whether the server takes a trailing stop in place of a stop loss. */
  trails: boolean;
  /** What a guaranteed stop is offered at, for a market order in a market that lists one; null otherwise. */
  guarantee: GuaranteeTerms | null;
  fields: LevelFields;
  toUsdDown: ((amount: Fixed) => Fixed) | null;
}

/** The ticket's levels, or null for a market that takes none. With both fields empty nothing is checked. */
export function checkTicketLevels(input: TicketLevelsInput): LevelCheck | null {
  const minBps = minLevelDistance(input.market.view);
  if (minBps === null) return null;
  const buy = input.side === "buy";
  // Whether the position held is on the other side and at least the order's size: the order then only reduces it.
  const reduces = input.held !== 0n && (input.held > 0n) !== buy && absFixed(input.held) >= input.qty;
  // A working order, or an order that only reduces the position, carries no guaranteed stop.
  const terms = input.resting || reduces ? null : input.guarantee;
  const inputs = readFields(input.fields, input.trails, terms !== null);
  const named = namedOf(inputs);
  const base = { guarantee: terms, held: input.heldLevels, positionQty: 0n, inherited: null, shut: false, skipStop: false, market: input.market, minBps, inputs, mid: input.market.mark, atExecution: false, onlyMoved: false, entry: input.price, toUsdDown: input.toUsdDown, capped: null, estimatedOn: "order" as const };
  const left = input.held + (buy ? input.qty : -input.qty);
  if (input.resting) {
    // A working order's levels are all measured from its own price when it is placed, and attach when it fills; what it opens, and
    // what it does to the position, are judged against the position held now.
    const note = input.held === 0n ? null : reduces ? TICKET_LEVELS_NOTES.restsReducing : (input.held > 0n) === (left > 0n) ? TICKET_LEVELS_NOTES.rests : TICKET_LEVELS_NOTES.restsReversing;
    return checked({ ...base, atExecution: true, long: buy, measured: named, reference: input.price, basis: "trigger", general: null, note, size: reduces ? 0n : minFixed(input.qty, absFixed(left)) });
  }
  const none = noLevels(named);
  // An empty size leaves the order's shape to the size field's own prompt.
  if (input.qty === 0n) return checked({ ...base, long: buy, measured: NO_LEVELS, reference: null, basis: "closing", general: null, note: null, size: 0n });
  if (!none && reduces) {
    return checked({ ...base, long: buy, measured: NO_LEVELS, reference: null, basis: "closing", general: REDUCING_ORDER_LEVELS, note: null, size: 0n });
  }
  const note = input.held === 0n || reduces ? null : (input.held > 0n) === (left > 0n) ? TICKET_LEVELS_NOTES.adds : TICKET_LEVELS_NOTES.reverses;
  // An add keeps the position's levels, so a level it names unchanged is not measured again; a new position or a reversal takes only the order's.
  const added = input.held !== 0n && (input.held > 0n) === (left > 0n);
  const measured = movedLevels(named, added ? input.heldLevels : NO_LEVELS);
  // A position holding no levels in this market needs a working order slot for its first pair.
  const general = (noLevels(measured) ? null : input.unmeasured) ?? (none ? null : levelSlotProblem(input.limits, noLevels(input.heldLevels)));
  // An add that names no stop, with or without a take profit, keeps the position's guaranteed stop over the larger position, whose premium is said though the stop is not measured again.
  const inherited = added && named.stopLoss === null && named.trailBps === null && input.heldLevels.guaranteed ? input.heldLevels.stopLoss : null;
  return checked({ ...base, positionQty: absFixed(left), inherited, long: left > 0n, measured, reference: input.closing, capped: input.capped, basis: "closing", general, note, size: minFixed(input.qty, absFixed(left)) });
}

/** What the position editor holds. */
export interface EditorLevelsInput {
  market: MarketModel;
  /** Whether the position already holds a level that the editor does not offer, as a knock-out holds its own, and so has its working order slot. */
  slotHeld?: boolean;
  /** The position's signed size, its entry and its levels. */
  qty: Fixed;
  entry: Fixed;
  held: Levels;
  /** What closing the whole position fills at now, which new or moved levels are measured from; null with no price, with `noClosing` saying why. */
  closing: Fixed | null;
  noClosing: string;
  /** Whether the market is shut or has no price, as the engine reads it: a guaranteed stop is then held to the shut-market rules, whatever estimate of the close the console has. */
  shut: boolean;
  /** The mark, where that closing price is the console's own and may be capped nearer it; null where it is the engine's. */
  capped: Fixed | null;
  limits: TicketLimits | null;
  /** Whether the server takes a trailing stop in place of a stop loss. */
  trails: boolean;
  /** What a guaranteed stop is offered at in this market; null where it offers none. */
  guarantee: GuaranteeTerms | null;
  fields: LevelFields;
  toUsdDown: ((amount: Fixed) => Fixed) | null;
}

/** The editor's check, and whether the fields change the position's levels: saving is offered only for a change nothing stops. */
export function checkEditorLevels(input: EditorLevelsInput): LevelCheck & { changed: boolean } {
  const minBps = minLevelDistance(input.market.view) ?? 0;
  const inputs = readFields(input.fields, input.trails, input.guarantee !== null);
  const named = namedOf(inputs);
  const measured = movedLevels(named, input.held);
  // While its market cannot trade the engine measures no guaranteed stop moved further away; a guaranteed stop may also become an ordinary stop loss, or be removed, with no price.
  const further = input.shut && measured.guaranteed && measured.stopLoss !== null && movedFurther(input.qty > 0n, input.held, measured.stopLoss);
  const priced = further ? { ...measured, stopLoss: null, guaranteed: false } : measured;
  const unmeasured = input.closing === null && !noLevels(priced) ? input.noClosing : null;
  const general = unmeasured ?? levelSlotProblem(input.limits, noLevels(input.held) && !noLevels(named) && input.slotHeld !== true);
  const check = checked({ market: input.market, minBps, inputs, mid: input.market.mark, atExecution: false, onlyMoved: true, long: input.qty > 0n, measured, reference: input.closing, capped: input.capped, basis: "closing", general, note: EDITOR_LEVELS_NOTE, estimatedOn: "position", entry: input.entry, size: absFixed(input.qty), toUsdDown: input.toUsdDown, guarantee: input.guarantee, held: input.held, positionQty: absFixed(input.qty), inherited: null, shut: input.shut, skipStop: further });
  const refused = KINDS.some((kind) => inputs.levels[kind].kind === "refused") || inputs.trail.kind === "refused";
  const changed = !refused && (named.takeProfit !== input.held.takeProfit || named.stopLoss !== input.held.stopLoss || named.trailBps !== input.held.trailBps || named.guaranteed !== input.held.guaranteed);
  return { ...check, changed };
}
