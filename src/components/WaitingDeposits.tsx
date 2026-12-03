"use client";

/**
 * The deposits the server has not credited because of their eligibility check (monkey-trading/console#582): each one the
 * account's history last left waiting or held, read again from its access route, with why it waits and what the trader can
 * do. A deposit its route no longer holds has been credited or has moved on, and leaves the list.
 */

import { useEffect, useEffectEvent, useMemo, useState } from "react";

import { confirmed, waitText, waitingDeposits, type WaitingDeposit } from "@/lib/deposit-wait";
import { parseFixed } from "@/lib/fixed";
import { formatUsdc } from "@/lib/vault";

import { useConsole, useSession } from "./ConsoleProvider";

/** Each deposit as its route reads, by reference: the deposit, or null once the route holds it no longer. */
type Reads = Record<string, WaitingDeposit | null>;

/** Nothing while no deposit waits. */
export function WaitingDeposits() {
  const { store } = useSession();
  const { history } = useConsole();
  const candidates = useMemo(() => waitingDeposits(history), [history]);
  const [reads, setReads] = useState<Reads>({});
  const key = candidates.map((deposit) => `${deposit.chainRef}:${deposit.held}`).join(",");
  // The candidates are read again only when a deposit or its state changes, not on every event the history gains.
  const readAll = useEffectEvent((alive: () => boolean) => {
    const { stats } = store.deps.client;
    for (const deposit of candidates) {
      const read = deposit.held
        ? stats.heldDeposit(deposit.chainRef).then((hold) => confirmed(deposit, hold === null ? null : { held: true, reason: hold.reason }))
        : stats.pendingDeposit(deposit.chainRef).then((pending) => confirmed(deposit, pending === null ? null : { held: false }));
      // A failed read leaves the deposit as the history last showed it.
      read.then((result) => alive() && setReads((previous) => ({ ...previous, [deposit.chainRef]: result })), () => undefined);
    }
  });
  useEffect(() => {
    let live = true;
    readAll(() => live);
    return () => {
      live = false;
    };
  }, [store, key]);
  const shown = candidates.flatMap((deposit) => {
    const read = reads[deposit.chainRef];
    return read === null ? [] : [read ?? deposit];
  });
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="waiting-deposits-title" className="p-4">
      <h4 id="waiting-deposits-title" className="text-label tracking-caps text-fg-3 uppercase">Deposits not yet credited</h4>
      <ul className="mt-3 space-y-2">
        {shown.map((deposit) => {
          const text = waitText(deposit.held, deposit.reason);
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
    </section>
  );
}
