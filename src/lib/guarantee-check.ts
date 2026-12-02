/**
 * What the deal ticket and the position editor check of a guaranteed stop loss before anything is signed, as the engine's V97
 * checks it (`guaranteed_stop/request.rs`): a stop set anew, moved or newly guaranteed lies at least the market's distance for
 * guaranteed stops beyond the closing price, widened by the market's stress level; while the market cannot trade it may only be
 * moved further away, made ordinary or removed. With it, the premium it would charge and that the premium is held back.
 */

import type { GuaranteedStopSpecWire } from "./engine/types";
import { formatUsd, type Fixed } from "./fixed";
import { describeGuaranteedRefusal, GUARANTEE_SHUT, guaranteePremiumWords } from "./guaranteed-words";
import { checkLevel, guaranteedMinDistanceBps, guaranteedPremium, type Levels } from "./levels";

/** What a market offers a guaranteed stop at now: its terms, its stress level's size-spread multiple in bps, and the USD conversion that rounds up. */
export interface GuaranteeTerms {
  spec: GuaranteedStopSpecWire;
  multiplierBps: number;
  toUsdUp: ((amount: Fixed) => Fixed) | null;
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
  places: number;
}

/** What the checks found: the problem under the stop field, and the sentence on the premium it would charge. */
export interface GuaranteeCheck {
  problem: string | null;
  note: string | null;
}

/** Whether a guaranteed stop at `level` is further from the closing price than the guaranteed stop `held` for a position that is long when `long`. */
export const movedFurther = (long: boolean, held: Levels, level: Fixed): boolean => held.guaranteed && held.stopLoss !== null && (long ? level < held.stopLoss : level > held.stopLoss);

export function checkGuarantee(draft: GuaranteeDraft): GuaranteeCheck {
  const { terms, level } = draft;
  if (terms === null || level === null) return { problem: null, note: null };
  const premium = terms.toUsdUp === null || draft.qty === 0n ? null : guaranteedPremium(draft.qty, level, terms.spec, terms.toUsdUp);
  const said = premium === null ? null : guaranteePremiumWords(formatUsd(premium));
  if (!draft.measured.guaranteed) return { problem: null, note: said };
  if (draft.reference === null) return { problem: draft.shut && !movedFurther(draft.long, draft.held, level) ? GUARANTEE_SHUT : null, note: said };
  const refusal = checkLevel("stop_loss", level, draft.long, draft.reference, guaranteedMinDistanceBps(terms.spec, terms.multiplierBps));
  return { problem: refusal === null ? null : describeGuaranteedRefusal(refusal, draft.long, draft.places), note: said };
}
