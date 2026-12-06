"use client";

/**
 * The deposits the server has not credited because of their eligibility check (monkey-trading/console#582), with why each
 * waits and what the trader can do. `WaitingFollower` (`lib/deposit-wait-follow.ts`) keeps the list current: loaded on
 * open and on the stream's return, each with a catch-up, and changed between loads only by the account's events. A status
 * region says what the list says, so each change, a failure and the recovery after it, and a change of declaration are
 * announced.
 */

import { useEffect, useState } from "react";

import { subscribeConfirmed } from "@/lib/engine/client";
import { waitText } from "@/lib/deposit-wait";
import { WaitingFollower } from "@/lib/deposit-wait-follow";
import { EMPTY_VIEW, STALE_STATUS, UNCHECKED_STATUS, coverageNote, waitingHeading, waitingStatus, type WaitingView } from "@/lib/deposit-wait-reads";
import { parseFixed } from "@/lib/fixed";
import { formatUsdc } from "@/lib/vault";

import { useConsole, useSession } from "./ConsoleProvider";

/** The list, under a status region that stays mounted so each change is announced; while no deposit waits, only what it cannot check. */
export function WaitingDeposits() {
  const { store } = useSession();
  const { wallet, eligibility, accountRead } = useConsole();
  // Funding deposits to the wallet's own account, whichever account is selected for trading; its eligibility is read for it too.
  const account = wallet?.address ?? null;
  const declared = accountRead ? eligibility !== null : null;
  // The list, for the account it was read for, so another account's deposits never show.
  const [stored, setStored] = useState<{ account: string; view: WaitingView } | null>(null);
  useEffect(() => {
    if (account === null) return;
    const { client } = store.deps;
    const reads = { history: client.history.bind(client), pendingDeposit: client.stats.pendingDeposit, heldDeposit: client.stats.heldDeposit };
    const clock = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: ReturnType<typeof setTimeout> | undefined) => clearTimeout(timer), hidden: () => document.visibilityState === "hidden" };
    const follower = new WaitingFollower(reads, account, store.getSnapshot().stream, clock, (view) => setStored({ account, view }));
    // Its rows follow only commands a chain point has confirmed.
    const stopEvents = subscribeConfirmed(client, (message) => follower.onMessage(message));
    const stopFeed = client.watch((event) => {
      if (event.type === "feed") follower.onFeed(event.status);
    });
    const onVisible = () => follower.onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      follower.stop();
      stopEvents();
      stopFeed();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [store, account]);
  const view = stored?.account === account ? stored.view : EMPTY_VIEW;
  const note = coverageNote(view);
  return (
    <>
      <p role="status" className="sr-only">{waitingStatus(view, declared)}</p>
      {view.rows.length === 0 && view.stale && <p className="p-4 text-label text-fg-3">{UNCHECKED_STATUS}</p>}
      {view.rows.length === 0 && !view.stale && view.loaded && note !== null && <p className="p-4 text-label text-fg-3">{note}</p>}
      {view.rows.length > 0 && (
        <section aria-labelledby="waiting-deposits-title" className="p-4">
          <h4 id="waiting-deposits-title" className="text-label tracking-caps text-fg-3 uppercase">{waitingHeading(view)}</h4>
          <ul className="mt-3 space-y-2">
            {view.rows.map((deposit) => {
              const text = waitText(deposit.held, deposit.reason, declared);
              const amount = parseFixed(deposit.amount);
              return (
                <li key={deposit.chainRef} className="rounded border border-line-2 px-3 py-3 text-caption">
                  <p className="flex justify-between gap-2">
                    <span className="text-fg">{deposit.held ? "Deposit held" : "Deposit waiting"}</span>
                    <span className="text-fg-2">{amount === null ? "—" : formatUsdc(amount)}</span>
                  </p>
                  <p className={`mt-2 ${deposit.held ? "text-ember" : "text-fg-2"}`}>{text.why}</p>
                  {text.action !== null && <p className="mt-1 text-fg-3">{text.action}</p>}
                </li>
              );
            })}
          </ul>
          {view.stale && <p className="mt-2 text-label text-fg-3">{STALE_STATUS}</p>}
          {note !== null && <p className="mt-2 text-label text-fg-3">{note}</p>}
        </section>
      )}
    </>
  );
}
