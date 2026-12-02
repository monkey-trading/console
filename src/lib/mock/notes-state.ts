/** The mock's senior notes: their terms, holdings and redemption queue, as `engine_core::notes` holds them. */

import type { NoteTermsWire } from "../engine/notes-types";
import type { Fixed } from "../fixed";

/**
 * The terms the mock opens with: the engine's labelled development fixture (`config/anvil.toml`, a coupon of 5% a year and k of 3),
 * with a boost for each volume tier, and notices short enough to watch, as the mock's staking periods are.
 */
export const MOCK_NOTE_TERMS: NoteTermsWire = {
  coupon_bps: 500,
  tier_boosts_bps: [0, 1_000, 2_000, 3_000],
  coverage_bps: 30_000,
  redemption_notice_ms: 180_000,
  cut_notice_ms: 360_000,
};

/** One account's holding: its claim, the time the claim was last accrued to, and the part a queued redemption names. */
export interface MockHolding {
  claim: Fixed;
  accruedTo: number;
  redeeming: Fixed;
}

/** One queued redemption. */
export interface MockRedemption {
  ticket: number;
  account: string;
  amount: Fixed;
  due: number;
  whole: boolean;
}

/** The notes' state, which a mock node holds from its start. */
export class MockNotes {
  terms: NoteTermsWire = MOCK_NOTE_TERMS;
  /** Holdings by lowercase account address. */
  readonly holdings = new Map<string, MockHolding>();
  /** The queued redemptions in ticket order, which is the order they are paid. */
  readonly queue: MockRedemption[] = [];
  /** The next redemption's ticket; the engine's count starts at zero. */
  nextTicket = 0;
  /** The time every holding was last accrued to at a staking period's end. */
  accruedEpochEnd: number;

  constructor(startMs: number) {
    this.accruedEpochEnd = startMs;
  }
}
