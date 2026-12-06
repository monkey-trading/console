"use client";

/**
 * The bets page: yes or no questions on where BTC-USD and ETH-USD settle, each underlying's expiries and their questions with
 * the Yes and No prices, a ticket under the question chosen, and the connected account's bets with a Sell back button and
 * their results. The questions need no wallet. The read runs every second while the page is open and the server is trusted.
 */

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";

import { readBlock } from "@/lib/engine/attestation";
import { BETS_COSTS_NOTE, BETS_INTRO_NOTE, BETS_RULES_NOTE } from "@/lib/bet-words";
import { standingFills, withFill, type PendingFill } from "@/lib/bet-ticket";
import { betsFeed } from "@/lib/store/bets-feed";
import { feedProblem } from "@/lib/store/house-feed-text";
import type { ConsoleState } from "@/lib/store/state";
import { actingAddress } from "@/lib/sub-accounts";

import { useSession } from "../ConsoleProvider";
import { useHouseReads } from "../house/use-house-reads";
import { useFeed, useSelected } from "../house/use-feed";
import { selectEnclave } from "../market/use-enclave";
import { BetHoldings } from "./BetHoldings";
import { BetQuestions } from "./BetQuestions";
import { BetResults } from "./BetResults";

/** Whether the server is not trusted now, which hides the figures. */
const selectUntrusted = (s: ConsoleState): boolean => readBlock(s.attestation, "live") !== null;
/** The account the terminal acts for, and which of the store's account reads its read on screen came from. */
const selectReader = (s: ConsoleState) => ({ account: actingAddress(s), serial: s.account?.readSerial ?? null });

/** The bets screen; the console's layout supplies the provider, the access gate and the shell. */
export function BetsPage() {
  const { store } = useSession();
  const { blocked, simulated } = useHouseReads(true);
  const verified = useSelected(selectEnclave);
  // The read keeps to the last verified server while verification lapses, so a ticket's typed contracts survive it.
  const [last, setLast] = useState<string | null>(null);
  if (verified !== null && verified !== last) setLast(verified);
  const enclave = verified ?? last;
  const feed = useFeed(useMemo(() => betsFeed(store, enclave), [store, enclave]));
  const untrusted = useSelected(selectUntrusted);
  const board = feed.data;
  // Each question's last fill, from either panel, until an account read started after its reply is on screen: until then the read may not
  // hold it, and a buy of the other side could sell it back.
  const [fills, setFills] = useState<readonly PendingFill[]>([]);
  const reader = useSelected(selectReader);
  const standing = standingFills(fills, reader.account, reader.serial);
  if (standing.length !== fills.length) setFills(standing);
  const onFill = useCallback((fill: PendingFill) => setFills((held) => withFill(held, fill)), []);
  const problem = feedProblem(feed, "the bets");
  return (
    <div role="region" aria-label="Bets" tabIndex={0} className="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lead tracking-caps text-glow uppercase">Bets</h2>
          <Link href="/" className="inline-flex min-h-11 items-center text-caption text-fg-2 underline hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">Back to trading</Link>
        </div>
        <div className="max-w-prose space-y-2 text-caption leading-relaxed text-fg-2">
          <p>{BETS_INTRO_NOTE}</p>
          <p>{BETS_RULES_NOTE}</p>
          <p>{BETS_COSTS_NOTE}</p>
          {simulated && <p className="text-fg-3">This is a demo running in your browser, so every price and bet on this page is simulated.</p>}
        </div>
        {untrusted && <p className="text-data text-fg-2">Prices will appear once the trading server has been verified and connected.</p>}
        {!untrusted && blocked && board !== null && <p className="text-data text-fg-2">The prices have stopped updating, so they may be out of date.</p>}
        {!untrusted && board === null && feed.status === "unavailable" && <p className="text-data text-fg-2">This trading server does not offer bets.</p>}
        {!untrusted && board === null && feed.status !== "unavailable" && feed.status !== "failed" && <p className="min-h-[28rem] text-data text-fg-2">Loading bets…</p>}
        {!untrusted && problem !== null && <p className="text-label text-fg-3">{problem}</p>}
        {board !== null && (
          // The panels stay mounted while the server is not trusted, hidden, so each keeps what was typed.
          <div hidden={untrusted} className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <BetQuestions board={board} stale={blocked || feed.stale} fills={standing} onFill={onFill} />
            <div className="flex flex-col gap-3">
              <BetHoldings board={board} fills={standing} onFill={onFill} />
              <BetResults />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
