"use client";

/**
 * The deposits the server has not credited because of their eligibility check (monkey-trading/console#582): each one the
 * wallet's own account's screening events last left waiting or held, confirmed by its access route, with why it waits and
 * what the trader can do. It is read on open and every 15 seconds while the page is on screen and the tab visible, a failed
 * read backing off (5 s doubling to 2 minutes) and keeping what it showed, said to be possibly out of date.
 */

import { useEffect, useState } from "react";

import { waitText } from "@/lib/deposit-wait";
import { STALE_STATUS, readWaiting, waitingSummary, type WaitingRead } from "@/lib/deposit-wait-reads";
import { parseFixed } from "@/lib/fixed";
import { formatUsdc } from "@/lib/vault";

import { useConsole, useSession } from "./ConsoleProvider";

const EVERY_MS = 15_000;
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 120_000;

/** The list, under a status region that stays mounted so each change is announced; nothing is shown while no deposit waits. */
export function WaitingDeposits() {
  const { store } = useSession();
  // Funding deposits to the wallet's own account, whichever account is selected for trading.
  const account = useConsole().wallet?.address ?? null;
  // What was read, for the account it was read for, so another account's deposits never show.
  const [stored, setRead] = useState<{ account: string; read: WaitingRead } | null>(null);
  useEffect(() => {
    if (account === null) return;
    let live = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { client } = store.deps;
    const reads = { history: client.history.bind(client), pendingDeposit: client.stats.pendingDeposit, heldDeposit: client.stats.heldDeposit };
    const run = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const next = await readWaiting(reads, account);
          failures = next.unconfirmed ? failures + 1 : 0;
          if (live) setRead({ account, read: next });
        } catch {
          failures += 1;
          if (live) setRead((previous) => (previous?.account === account ? { account, read: { ...previous.read, unconfirmed: true } } : previous));
        }
      }
      if (live) timer = setTimeout(run, failures === 0 ? EVERY_MS : Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS));
    };
    void run();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [store, account]);
  const read = stored?.account === account ? stored.read : null;
  const deposits = read?.deposits ?? [];
  return (
    <>
      <p role="status" className="sr-only">{waitingSummary(deposits)}</p>
      {deposits.length > 0 && (
        <section aria-labelledby="waiting-deposits-title" className="p-4">
          <h4 id="waiting-deposits-title" className="text-label tracking-caps text-fg-3 uppercase">Deposits not yet credited</h4>
          <ul className="mt-3 space-y-2">
            {deposits.map((deposit) => {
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
          {read?.unconfirmed === true && <p className="mt-2 text-label text-fg-3">{STALE_STATUS}</p>}
        </section>
      )}
    </>
  );
}
