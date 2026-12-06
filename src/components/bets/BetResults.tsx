"use client";

/** The account's latest bets bought, sold back and settled, from its history: what a settled bet paid, and a cancelled bet's refund. */

import { useEffect, useMemo } from "react";

import { betHistoryLines } from "@/lib/bet-words";
import { BET_HISTORY_SHOWN, betHistoryFeed, betHistoryKey } from "@/lib/store/bets-feed";
import { feedProblem } from "@/lib/store/house-feed-text";
import type { ConsoleState } from "@/lib/store/state";
import { actingAddress } from "@/lib/sub-accounts";
import { formatStamp } from "@/lib/time";

import { useSession } from "../ConsoleProvider";
import { Panel } from "../house/Panel";
import { useFeed, useSelected } from "../house/use-feed";

const selectAccount = (s: ConsoleState): string | null => (s.wallet === null ? null : actingAddress(s));
/** The newest event of the account history the store holds, which changes when the store reads it again after an event of the account's. */
const selectNewest = (s: ConsoleState): string | null => s.history[0]?.cursor ?? null;

/** The results panel, for the account the terminal acts for. */
export function BetResults() {
  const { store } = useSession();
  const account = useSelected(selectAccount);
  const feed = useFeed(useMemo(() => (account === null ? null : betHistoryFeed(store, account)), [store, account]));
  const newest = useSelected(selectNewest);
  // The store reads the account history again after each of its events, a settlement of a bet held included, and the bets' own read follows it.
  useEffect(() => {
    if (account !== null && newest !== null) store.houseStats.refresh(betHistoryKey(account));
  }, [store, account, newest]);
  if (account === null) return null;
  const lines = feed.data === null ? null : betHistoryLines(feed.data, BET_HISTORY_SHOWN);
  const problem = feedProblem(feed, "your recent bets");
  return (
    <Panel title="Recent activity" tip="These are your latest bets bought, sold back and settled. The account history on the trading page lists every one.">
      {lines === null ? (
        feed.status === "failed" ? null : <p className="text-data text-fg-2">Loading your recent bets…</p>
      ) : lines.length === 0 ? (
        <p className="text-data text-fg-2">You have no recent bets. When a bet settles, what it paid is shown here.</p>
      ) : (
        <ol className="flex flex-col">
          {lines.map((line) => (
            <li key={line.cursor} className="grid grid-cols-1 gap-1 border-b border-line py-2 text-caption last:border-b-0 sm:grid-cols-[7.5rem_1fr] sm:gap-3">
              <time className="text-fg-3">{formatStamp(line.ts)}</time>
              <span className="text-fg">{line.text}</span>
            </li>
          ))}
        </ol>
      )}
      {problem !== null && <p className="text-label text-fg-3">{problem}</p>}
    </Panel>
  );
}
