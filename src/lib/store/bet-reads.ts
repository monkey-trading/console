/** What the store keeps of an account's bets across its reads, for the bets page and the stream; not part of the snapshot. */

import { settlesHeld } from "../bets";
import type { EngineEvent, MarketId } from "../engine/types";

export class BetReads {
  /** Every bet market an account read held this session, which a settlement's frame may follow a read past. */
  readonly held = new Set<MarketId>();
  /** The account reads started this session; a fill is in every read numbered past the count when its reply came (`PendingFill.after`). */
  started = 0;

  /** Whether `events` settle a bet held this session: its payout is a history row that no event names, so the account is read with its history. */
  settles(events: readonly EngineEvent[]): boolean {
    return settlesHeld(events, this.held);
  }
}
