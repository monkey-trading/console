/** What the store keeps of an account's bets across its reads, for the bets page and the stream; not part of the snapshot. */

import { pendingStands, withFill, type PendingFill } from "../bet-ticket";
import { settlesHeld } from "../bets";
import type { EngineEvent, MarketId } from "../engine/types";

export class BetReads {
  /** Every bet market an account read held this session, which a settlement's frame may follow a read past. */
  readonly held = new Set<MarketId>();
  /** The account reads started this session; a fill is in every read numbered past the count when its reply came (`PendingFill.after`). */
  started = 0;
  /** The fills no read on screen has shown yet, of every account, kept as the page comes and goes and the account in use changes. */
  private list: readonly PendingFill[] = [];
  private readonly listeners = new Set<() => void>();

  /** The fills not yet read, as `useSyncExternalStore` reads them; the same list until one is recorded or released. */
  readonly fills = (): readonly PendingFill[] => this.list;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Records `fill` in place of an earlier one on its question (`withFill`). */
  record(fill: PendingFill): void {
    this.set(withFill(this.list, fill));
  }

  /** Releases the fills of `account` that the read numbered `serial`, now on screen, holds; another account's stay. */
  release(account: string, serial: number): void {
    const lower = account.toLowerCase();
    const kept = this.list.filter((fill) => fill.account !== lower || pendingStands(fill, account, serial));
    if (kept.length !== this.list.length) this.set(kept);
  }

  /** Whether `events` settle a bet held this session: its payout is a history row that no event names, so the account is read with its history. */
  settles(events: readonly EngineEvent[]): boolean {
    return settlesHeld(events, this.held);
  }

  private set(list: readonly PendingFill[]): void {
    this.list = list;
    for (const listener of this.listeners) listener();
  }
}
