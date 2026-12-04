/**
 * What the deal ticket and the position editor check of a guaranteed stop loss before anything is signed, as the engine's V97
 * checks it (`guaranteed_stop/request.rs`): a stop set anew, moved or newly guaranteed lies at least the market's distance for
 * guaranteed stops beyond the closing price, widened by the market's stress level; while the market cannot trade it may only be
 * moved further away, made ordinary or removed. With it, the premium it would charge and that the premium is held back.
 */

import type { GuaranteedStopSpecWire } from "./engine/types";
import { formatUsd, type Fixed } from "./fixed";
import { spokenRate } from "./fee-words";
import { describeGuaranteedRefusal, describeGuaranteedTooFar, GUARANTEE_NO_MARK, GUARANTEE_SHUT, GUARANTEE_TERMS_WAIT, guaranteePremiumRisesWords, guaranteePremiumWords, guaranteeRangeWords } from "./guaranteed-words";
import { checkLevel, guaranteedMaxDistanceBps, guaranteedMinDistanceBps, guaranteedPremium, guaranteedRateTenthBps, guaranteedReach, guaranteedTooFar, type Levels } from "./levels";

/** What a market offers a guaranteed stop at now: its terms, its stress level's size-spread multiple in bps, and the USD conversion that rounds up. */
export interface GuaranteeTerms {
  spec: GuaranteedStopSpecWire;
  /** The market's stress level's size-spread multiple, or null while the trading terms are not current, which a distance cannot then be checked against. */
  multiplierBps: number | null;
  toUsdUp: ((amount: Fixed) => Fixed) | null;
  /** The market's last index mark, which a guaranteed stop moved further away while the market cannot trade is held to the maximum distance of (V102). */
  lastMark?: Fixed | null;
}

/** What a guaranteed stop is checked against. */
export interface GuaranteeDraft {
  terms: GuaranteeTerms | null;
  /** The stop loss price, when it is guaranteed; null when it is not, or names no price. */
  level: Fixed | null;
  /** The levels this change sets anew or moves, and the levels the position holds. */
  measured: Levels;
  held: Levels;
  long: boolean;
  /** The closing price a new or moved stop is measured from; null with no price. */
  reference: Fixed | null;
  /** Whether the position cannot be measured because its market is shut or has no price, where a guaranteed stop is held to the shut-market rules. */
  shut: boolean;
  /** The units of the position the premium is charged on, after the order or as it stands. */
  qty: Fixed;
  /** The level of a guaranteed stop the position keeps through an order that names no stop, whose premium on the larger position is said though it is not measured again; null otherwise. */
  inherited: Fixed | null;
  places: number;
}

/** What the checks found: the problem under the stop field, the sentence on the premium it would charge, and the distances a guaranteed stop may lie at. */
export interface GuaranteeCheck {
  problem: string | null;
  note: string | null;
  /** From V102, the range of distances the market allows now, said under the stop field while the stop is guaranteed; null where it has no maximum or the terms are not current. */
  range: string | null;
}

/** Whether a guaranteed stop at `level` is further from the closing price than the guaranteed stop `held` for a position that is long when `long`. */
export const movedFurther = (long: boolean, held: Levels, level: Fixed): boolean => held.guaranteed && held.stopLoss !== null && (long ? level < held.stopLoss : level > held.stopLoss);

/** What the checks find of a guaranteed stop `draft` names or keeps. */
export function checkGuarantee(draft: GuaranteeDraft): GuaranteeCheck {
  const { terms } = draft;
  const level = draft.level ?? draft.inherited;
  if (terms === null || level === null) return { problem: null, note: null, range: null };
  const min = terms.multiplierBps === null ? null : guaranteedMinDistanceBps(terms.spec, terms.multiplierBps);
  const max = terms.multiplierBps === null ? null : guaranteedMaxDistanceBps(terms.spec, terms.multiplierBps);
  const range = draft.level !== null && draft.measured.guaranteed && min !== null && max !== null ? guaranteeRangeWords(spokenRate(min), spokenRate(max)) : null;
  // Where the market charges more for a stop set further out, the premium is said at the distance chosen, which a stop kept through an order has set already and the console cannot read.
  const rises = terms.spec.premium_slope_milli !== undefined;
  // A stop the position holds as it is keeps the rate it was set at, which the console does not read, so none is said for it.
  const rate = !rises ? terms.spec.premium_tenth_bps : draft.level !== null && draft.measured.guaranteed && draft.reference !== null && min !== null ? guaranteedRateTenthBps(terms.spec, draft.long, draft.level, draft.reference, min) : null;
  const premium = terms.toUsdUp === null || draft.qty === 0n || rate === null ? null : guaranteedPremium(draft.qty, level, terms.spec, terms.toUsdUp, rate);
  const said = premium === null ? null : rises ? guaranteePremiumRisesWords(formatUsd(premium)) : guaranteePremiumWords(formatUsd(premium));
  if (draft.level === null || !draft.measured.guaranteed) return { problem: null, note: said, range };
  if (draft.reference === null) {
    if (!draft.shut) return { problem: null, note: said, range };
    if (!movedFurther(draft.long, draft.held, level)) return { problem: GUARANTEE_SHUT, note: said, range };
    // Moved further away while the market cannot trade, a stop is still held to the maximum distance of the last mark.
    if (max === null) return { problem: null, note: said, range };
    const mark = terms.lastMark ?? null;
    if (mark === null) return { problem: GUARANTEE_NO_MARK, note: said, range };
    return { problem: guaranteedTooFar(draft.long, level, mark, max) ? describeGuaranteedTooFar({ bound: draft.long ? mark - guaranteedReach(mark, max) : mark + guaranteedReach(mark, max), reference: mark, maxDistanceBps: max }, draft.long, draft.places) : null, note: said, range };
  }
  if (min === null) return { problem: GUARANTEE_TERMS_WAIT, note: said, range };
  const refusal = checkLevel("stop_loss", level, draft.long, draft.reference, min);
  if (refusal !== null) return { problem: describeGuaranteedRefusal(refusal, draft.long, draft.places), note: said, range };
  // A stop further out than the market allows is refused, measured as the engine does, its reach rounded up as the minimum is.
  const tooFar = max !== null && guaranteedTooFar(draft.long, level, draft.reference, max);
  const bound = max === null ? null : draft.long ? draft.reference - guaranteedReach(draft.reference, max) : draft.reference + guaranteedReach(draft.reference, max);
  return { problem: tooFar && bound !== null && max !== null ? describeGuaranteedTooFar({ bound, reference: draft.reference, maxDistanceBps: max }, draft.long, draft.places) : null, note: said, range };
}
