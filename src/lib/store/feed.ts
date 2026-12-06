/** The activity feed: which events are the viewer's, and how a batch of stream messages becomes feed lines. */

import type { EngineEvent, MarketId, StreamMessage } from "../engine/types";
import { describeEvent } from "../messages";

export interface FeedLine {
  id: number;
  ts: number;
  text: string;
  /** The account the line is about, when it is about one. */
  account?: string;
  /** The log message the line comes from, whose withdrawal takes the line with it. */
  offset?: string;
}

export const FEED_LIMIT = 150;

/**
 * The account an event is for, lower-cased: its own `account`, or the trader a custody deposit
 * receipt names.
 */
export function eventAccount(event: EngineEvent): string | undefined {
  if ("account" in event) return event.account?.toLowerCase(); // a house deposit's account is null: nobody's
  if (event.type === "custody_deposit_changed" && event.receipt.beneficiary.kind === "trader") return event.receipt.beneficiary.account.toLowerCase();
  return undefined;
}

/** Whether an event belongs in this user's activity: market events, and events of their own account, or of any of the accounts named. */
export function isMine(event: EngineEvent, mine: string | readonly string[] | undefined): boolean {
  if (!("account" in event)) return true;
  if (mine === undefined || event.account === null) return false;
  const account = event.account.toLowerCase();
  return (typeof mine === "string" ? [mine] : mine).some((m) => m.toLowerCase() === account);
}

/** Activity lines for a batch of messages, newest first, as the stream handler adds them; `nextId` numbers each line. */
export function feedFrom(messages: readonly StreamMessage[], markets: readonly { id: MarketId; symbol: string }[], mine: string | undefined, nextId: () => number): FeedLine[] {
  const symbolOf = (id: MarketId) => markets.find((m) => m.id === id)?.symbol ?? `market ${id}`;
  const lines = messages.flatMap((message) =>
    message.events.flatMap((event) => {
      if (!isMine(event, mine)) return [];
      const text = describeEvent(event, symbolOf);
      return text === null ? [] : [{ id: nextId(), ts: message.ts, text, offset: message.offset, ...("account" in event && event.account !== null ? { account: event.account.toLowerCase() } : {}) }];
    }),
  );
  return lines.reverse().slice(0, FEED_LIMIT);
}

/** How many lines below the list's end are kept for a withdrawal to show again, of those a chain point has confirmed and, apart, of the rest. */
const HELD_LIMIT = 4 * FEED_LIMIT;

/**
 * The lines the activity list's limit cut off, newest first, kept so that withdrawing lines no chain point confirmed shows the ones
 * they pushed below the end again, as a list that never showed them would. The confirmed lines count against their own limit and the
 * unconfirmed against theirs, so no run of unconfirmed lines evicts a confirmed one. Not part of the snapshot.
 */
export class FeedHold {
  private held: FeedLine[] = [];

  /** `unconfirmed` names the log messages shown that no chain point has confirmed yet. */
  constructor(private readonly unconfirmed: () => readonly string[]) {}

  /** `lines` above `feed`, cut to the limit, keeping what the cut takes. */
  add(lines: readonly FeedLine[], feed: readonly FeedLine[]): FeedLine[] {
    const all = [...lines, ...feed];
    this.held = [...all.slice(FEED_LIMIT), ...this.held];
    if (this.held.length > HELD_LIMIT) this.bound();
    return all.slice(0, FEED_LIMIT);
  }

  /** `feed`'s lines that `keep` holds to, filled to the limit from the kept lines below its end. */
  keep(feed: readonly FeedLine[], keep: (line: FeedLine) => boolean): FeedLine[] {
    const kept = feed.filter(keep);
    const held = this.held.filter(keep);
    const refill = held.slice(0, Math.max(0, FEED_LIMIT - kept.length));
    this.held = held.slice(refill.length);
    return [...kept, ...refill];
  }

  /** Keeps the newest `HELD_LIMIT` confirmed lines and, apart, the newest `HELD_LIMIT` unconfirmed ones. */
  private bound(): void {
    const unconfirmed = new Set(this.unconfirmed());
    let confirmed = 0;
    let pending = 0;
    this.held = this.held.filter((line) => (line.offset !== undefined && unconfirmed.has(line.offset) ? ++pending : ++confirmed) <= HELD_LIMIT);
  }
}
