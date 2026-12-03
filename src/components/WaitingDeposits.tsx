"use client";

/**
 * The deposits the server has not credited because of their eligibility check (monkey-trading/console#582), with why each
 * waits and what the trader can do. The list is loaded when the page opens and when the stream comes back from a gap,
 * which it resumes past, each time again `CATCH_UP_MS` later, once the history index has taken what the stream carried
 * before it; in between it follows the wallet's own account's events: a waiting or held event sets its deposit's row, and
 * a credit reads the rows' routes again, or loads the list while a load is owed (`lib/deposit-wait-reads.ts`). A failed
 * read keeps what the list showed, says it may be out of date, and owes a load, retried after a backoff (5 s doubling to 2
 * minutes) until one succeeds in full; a retry or catch-up due while the tab is hidden waits until it is visible. A status
 * region says what the list says, so each change, a failure and the recovery after it, and a change of declaration are
 * announced.
 */

import { useEffect, useState } from "react";

import { waitText } from "@/lib/deposit-wait";
import { EMPTY_VIEW, STALE_STATUS, UNCHECKED_STATUS, afterCredit, concernsWaiting, coverageNote, creditsAccount, failedRead, feedReturned, loadWaiting, waitingStatus, withEvents, type WaitingView } from "@/lib/deposit-wait-reads";
import { parseFixed } from "@/lib/fixed";
import { formatUsdc } from "@/lib/vault";

import { useConsole, useSession } from "./ConsoleProvider";

const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 120_000;
/** How long after a load on open or on the stream's return it is made again, by when the history index has taken what the stream carried before. */
const CATCH_UP_MS = 10_000;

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
    let live = true;
    let failures = 0;
    // Whether a load on open or on the stream's return still owes its catch-up, which its first full success schedules.
    let catchUpOwed = false;
    // The one timer, a retry or a catch-up; one that fires while the tab is hidden is parked until it is visible again.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let parked: (() => void) | null = null;
    const later = (work: () => void, ms: number) => {
      clearTimeout(timer);
      parked = null;
      timer = setTimeout(() => (document.visibilityState === "hidden" ? (parked = work) : work()), ms);
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden" || parked === null) return;
      const work = parked;
      parked = null;
      work();
    };
    document.addEventListener("visibilitychange", onVisible);
    let view = EMPTY_VIEW;
    const { client } = store.deps;
    const reads = { history: client.history.bind(client), pendingDeposit: client.stats.pendingDeposit, heldDeposit: client.stats.heldDeposit };
    // Every step runs after the one before, so a load and the events that arrive during it apply in order. After a step
    // that read the server, an owed load is retried after the backoff, and a load's full success schedules its catch-up;
    // a step that only applies events reads nothing and leaves the timer as it is.
    let steps = Promise.resolve();
    const run = (step: () => Promise<WaitingView>, readsServer: boolean) => {
      steps = steps.then(async () => {
        if (!live) return;
        try {
          view = await step();
        } catch {
          view = failedRead(view);
        }
        if (!live) return;
        setStored({ account, view });
        if (!readsServer) return;
        if (view.reload) {
          failures += 1;
          later(() => load(false), Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS));
        } else {
          failures = 0;
          if (catchUpOwed) {
            catchUpOwed = false;
            later(() => load(false), CATCH_UP_MS);
          }
        }
      });
    };
    const load = (catchUp: boolean) => {
      catchUpOwed ||= catchUp;
      run(() => loadWaiting(reads, account, view), true);
    };
    load(true);
    const stopEvents = client.subscribe((message) => {
      if (!concernsWaiting(account, message.events)) return;
      const credited = creditsAccount(account, message.events);
      run(async () => {
        const next = withEvents(view, account, message.seq, message.events);
        return credited ? afterCredit(reads, account, next) : next;
      }, credited);
    });
    // What the stream did not carry, before its first connection or during a gap, is loaded.
    let feed = store.getSnapshot().stream;
    const stopFeed = client.watch((event) => {
      if (event.type !== "feed") return;
      const was = feed;
      feed = event.status;
      if (feedReturned(was, event.status)) load(true);
    });
    return () => {
      live = false;
      stopEvents();
      stopFeed();
      clearTimeout(timer);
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
          <h4 id="waiting-deposits-title" className="text-label tracking-caps text-fg-3 uppercase">Deposits not yet credited</h4>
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
