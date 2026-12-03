"use client";

/**
 * The deposits the server has not credited because of their eligibility check (monkey-trading/console#582): each one the
 * wallet's own account's screening events last left waiting or held, confirmed by its access route at a bounded pace, with
 * why it waits and what the trader can do. It is read on open and every 15 seconds while the page is on screen and the tab
 * visible, a failed read backing off (5 s doubling to 2 minutes) and keeping what it showed, said to be possibly out of
 * date, or that nothing could be checked before anything was read; a status region announces each change, and the recovery
 * after a failure. What a waiting deposit needs follows whether the account has declared its eligibility now, and lines say
 * while older deposits are still being checked and from when the server's history lets deposits be checked.
 */

import { useEffect, useEffectEvent, useState } from "react";

import { waitText } from "@/lib/deposit-wait";
import { FIRST_READ, SCANNING_STATUS, STALE_STATUS, UNCHECKED_STATUS, afterRead, readWaiting, retentionNote, type WaitingShown } from "@/lib/deposit-wait-reads";
import { parseFixed } from "@/lib/fixed";
import { formatUsdc } from "@/lib/vault";

import { useConsole, useSession } from "./ConsoleProvider";

const EVERY_MS = 15_000;
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 120_000;

/** The list, under a status region that stays mounted so each change is announced; while no deposit waits, only from when deposits are checked. */
export function WaitingDeposits() {
  const { store } = useSession();
  const { wallet, eligibility, accountRead } = useConsole();
  // Funding deposits to the wallet's own account, whichever account is selected for trading; its eligibility is read for it too.
  const account = wallet?.address ?? null;
  const declared = accountRead ? eligibility !== null : null;
  const declaredNow = useEffectEvent(() => declared);
  // What was read, for the account it was read for, so another account's deposits never show; whether the last read failed; and what was last announced.
  const [stored, setRead] = useState<({ account: string } & WaitingShown) | null>(null);
  useEffect(() => {
    if (account === null) return;
    let live = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { client } = store.deps;
    const reads = { history: client.history.bind(client), pendingDeposit: client.stats.pendingDeposit, heldDeposit: client.stats.heldDeposit };
    let carry = FIRST_READ;
    const run = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const next = await readWaiting(reads, account, carry);
          carry = next.carry;
          failures = next.unconfirmed ? failures + 1 : 0;
          const declaredAt = declaredNow();
          if (live) setRead((previous) => ({ account, ...afterRead(previous?.account === account ? previous : null, next, declaredAt) }));
        } catch {
          failures += 1;
          if (live) setRead((previous) => ({ account, ...afterRead(previous?.account === account ? previous : null, null) }));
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
  const mine = stored?.account === account ? stored : null;
  const deposits = mine?.read?.deposits ?? [];
  const stale = mine !== null && (mine.failed || mine.read?.unconfirmed === true);
  const retained = mine?.read?.retainedFromMs ?? null;
  return (
    <>
      <p role="status" className="sr-only">{mine?.announced ?? ""}</p>
      {deposits.length === 0 && mine?.failed === true && <p className="p-4 text-label text-fg-3">{UNCHECKED_STATUS}</p>}
      {deposits.length === 0 && mine?.failed === false && mine.read?.complete === false && <p className="p-4 text-label text-fg-3">{SCANNING_STATUS}</p>}
      {deposits.length === 0 && mine?.failed === false && retained !== null && <p className="p-4 text-label text-fg-3">{retentionNote(retained)}</p>}
      {deposits.length > 0 && (
        <section aria-labelledby="waiting-deposits-title" className="p-4">
          <h4 id="waiting-deposits-title" className="text-label tracking-caps text-fg-3 uppercase">Deposits not yet credited</h4>
          <ul className="mt-3 space-y-2">
            {deposits.map((deposit) => {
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
          {stale && <p className="mt-2 text-label text-fg-3">{STALE_STATUS}</p>}
          {mine?.read?.complete === false && <p className="mt-2 text-label text-fg-3">{SCANNING_STATUS}</p>}
          {retained !== null && <p className="mt-2 text-label text-fg-3">{retentionNote(retained)}</p>}
        </section>
      )}
    </>
  );
}
