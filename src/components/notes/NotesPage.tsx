"use client";

/**
 * The senior notes page: what the notes are and what they risk, their terms, the connected account's holding with the forms to
 * subscribe and redeem, and the redemption queue. The terms and the queue need no wallet. The read runs only while the page is
 * open and the server is trusted, and the page reads it again as soon as its own request is answered.
 */

import Link from "next/link";
import { useMemo, useState } from "react";

import { readBlock } from "@/lib/engine/attestation";
import { standingOf } from "@/lib/notes-view";
import { actingAddress } from "@/lib/sub-accounts";
import { feedProblem } from "@/lib/store/house-feed-text";
import { notesFeed } from "@/lib/store/notes-feed";
import type { ConsoleState } from "@/lib/store/state";

import { useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useHouseReads } from "../house/use-house-reads";
import { useFeed, useSelected } from "../house/use-feed";
import { selectEnclave } from "../market/use-enclave";
import { NotesHolding } from "./NotesHolding";
import { NotesQueue } from "./NotesQueue";
import { NotesTerms } from "./NotesTerms";

/** What the notes are, and what a holder risks. */
const INTRO = "Senior notes let you lend USDC to the house in return for a yearly coupon, which is added to your claim at the end of each staking period. Notes earn no MONKEY and no share of the house's profit, and they cannot be used as margin.";
const RISK = "Notes take losses only after the house's own equity, which belongs to MONKEY stakers, has been used up. If that happens, the notes are worth less than their claims until the house recovers, and you could lose part or all of what you lend.";
const PAYMENT = "A redemption is paid once its notice period has run and the house has the cash to pay it, in the order the requests were made, at the value of the notes on the day it is paid. If the notes are worth nothing on that day, the redemption pays nothing and the claim ends.";

// A sub-account no cash has reached has no read of its own: it holds no notes, and its owner's tier, which it shares, is the main account's.
export const selectHolder = (s: ConsoleState) => ({ address: actingAddress(s), account: s.account, tierOf: s.account ?? (s.subAccounts.acting === null ? null : s.mainAccount), read: s.accountRead, readFailed: s.notices.accountRead !== undefined });
/** Whether the server is not trusted now, which hides the figures; live prices stopping does not, since nothing here reads them. */
const selectUntrusted = (s: ConsoleState): boolean => readBlock(s.attestation, "live") !== null;

/** The senior notes screen; the console's layout supplies the provider, the access gate and the shell. */
export function NotesPage() {
  const { store } = useSession();
  const { blocked, simulated } = useHouseReads(true);
  const verified = useSelected(selectEnclave);
  // The read keeps to the last verified server while verification lapses, so what is typed in the forms survives it.
  const [last, setLast] = useState<string | null>(null);
  if (verified !== null && verified !== last) setLast(verified);
  const enclave = verified ?? last;
  const feed = useFeed(useMemo(() => notesFeed(store, enclave), [store, enclave]));
  const { address, account, tierOf, read, readFailed } = useSelected(selectHolder);
  const untrusted = useSelected(selectUntrusted);
  const view = feed.data;
  const problem = feedProblem(feed, "the senior notes");
  return (
    <div role="region" aria-label="Senior notes" tabIndex={0} className="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lead tracking-caps text-glow uppercase">Senior notes</h2>
          <Link href="/" className="inline-flex min-h-11 items-center text-caption text-fg-2 underline hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">Back to trading</Link>
        </div>
        <div className="max-w-prose space-y-2 text-caption leading-relaxed text-fg-2">
          <p>{INTRO}</p>
          <p>{RISK}</p>
          <p>{PAYMENT}</p>
          {simulated && <p className="text-fg-3">This is a demo running in your browser, so every figure on this page is simulated.</p>}
        </div>
        {untrusted && <p className="text-data text-fg-2">Figures will appear once the trading server has been verified and connected.</p>}
        {!untrusted && blocked && view !== null && <p className="text-data text-fg-2">The figures have stopped updating, so they may be out of date.</p>}
        {!untrusted && view === null && feed.status === "unavailable" && <p className="text-data text-fg-2">This trading server does not offer senior notes.</p>}
        {!untrusted && view === null && feed.status !== "unavailable" && feed.status !== "failed" && <p className="min-h-[28rem] text-data text-fg-2">Loading senior notes…</p>}
        {!untrusted && problem !== null && <p className="text-label text-fg-3">{problem}</p>}
        {view !== null && (
          // The panels stay mounted while the server is not trusted, hidden, so each keeps what was typed.
          <div hidden={untrusted} className="grid items-start gap-3 lg:grid-cols-2">
            <div className="flex flex-col gap-3">
              <NotesTerms view={view} tier={address === null || !read ? null : (tierOf?.volume?.tier ?? 0)} />
              <NotesQueue view={view} address={address} />
            </div>
            {address === null ? (
              <p className="rounded-xl border border-line-2 p-4 text-caption text-fg-2">Connect a wallet from the top bar to see your senior notes and to subscribe or redeem. Your wallet signs each request.</p>
            ) : !read ? (
              // Nothing is said of the holding until the account read has landed, so an unread account is not taken for one with no notes.
              <div className="min-h-64 rounded-xl border border-line-2 p-4 text-caption text-fg-2">{readFailed ? null : "Loading your account…"}<Notice surface="accountRead" /></div>
            ) : (
              <div>
                <NotesHolding view={view} holding={account?.notes} address={address} standing={standingOf(view)} />
                <Notice surface="accountRead" />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
