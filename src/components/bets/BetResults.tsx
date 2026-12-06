"use client";

/** The account's latest bets bought, sold back and settled, from its history: what a settled bet paid, and a cancelled bet's refund. */

import { betHistoryLines } from "@/lib/bet-words";
import type { ConsoleState } from "@/lib/store/state";
import { formatStamp } from "@/lib/time";

import { Panel } from "../house/Panel";
import { useSelected } from "../house/use-feed";

/** How many of the latest lines the panel shows; the account history lists every one. */
const SHOWN = 20;

const selectLines = (s: ConsoleState) => ({ connected: s.wallet !== null, read: s.accountHistory === "read", lines: betHistoryLines(s.history, SHOWN) });

/** The results panel. */
export function BetResults() {
  const { connected, read, lines } = useSelected(selectLines);
  if (!connected) return null;
  return (
    <Panel title="Recent activity" tip="Your latest bets bought, sold back and settled. The account history on the trading page lists every one.">
      {!read ? (
        <p className="text-data text-fg-2">Loading your account history…</p>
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
    </Panel>
  );
}
