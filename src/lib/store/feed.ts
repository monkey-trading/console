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
