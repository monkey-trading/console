"use client";

/** The Accounts page: the wallet's accounts with their figures, the owner's standing, the control that opens the next sub-account and the one that moves cash between accounts. */

import Link from "next/link";
import { useMemo } from "react";

import { accountRows } from "@/lib/accounts-view";
import { STANDING_NOTE } from "@/lib/accounts-words";
import { accountsFeed } from "@/lib/store/accounts-feed";
import { actingAddress, offersSubAccounts, SUB_ACCOUNTS_UNAVAILABLE } from "@/lib/sub-accounts";
import { currentParams } from "@/lib/ticket-figures";
import { tierStanding } from "@/lib/tier-view";

import { AccountCard } from "./AccountCard";
import { useConsole, useSession } from "./ConsoleProvider";
import { useHouseReads } from "./house/use-house-reads";
import { useFeed } from "./house/use-feed";
import { Notice } from "./Notice";
import { OpenSubAccount } from "./OpenSubAccount";
import { TransferForm } from "./TransferForm";

const DASH = "—";

/** Accounts screen; the console's layout supplies the provider, the access gate and the shell. */
export function AccountsPage() {
  const state = useConsole();
  const { store } = useSession();
  useHouseReads(true);
  const { wallet, subAccounts, protocolVersion } = state;
  const offered = offersSubAccounts(protocolVersion);
  // The feed follows the wallet's accounts, so it reads again, at once, when a sub-account opens.
  const spec = useMemo(() => (wallet === null || !offered ? null : accountsFeed(store, { wallet, subAccounts })), [store, wallet, offered, subAccounts]);
  const feed = useFeed(spec);
  // Figures are current only while the last read succeeded: after a failure the ones held are marked, and no transfer limit is taken from them.
  const read = feed.data !== null && feed.status === "ready" && !feed.stale;
  const rows = wallet === null ? [] : accountRows(wallet.address, subAccounts.owned, feed.data);
  const inUse = actingAddress(state)?.toLowerCase();
  // The owner's standing is the main account's, which every account of the wallet shares.
  const owner = rows[0]?.account ?? null;
  const standing = tierStanding(owner, currentParams(state));
  const toxicity = owner?.toxicity;
  return (
    <div role="region" aria-label="Accounts" tabIndex={0} className="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
      <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lead tracking-caps text-glow uppercase">Accounts</h2>
          <Link href="/" className="inline-flex min-h-11 items-center text-caption text-fg-2 underline hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">Back to trading</Link>
        </div>
        {wallet === null && <p className="rounded-xl border border-line-2 p-4 text-caption text-fg-2">Connect a wallet from the top bar to see your accounts.</p>}
        {wallet !== null && protocolVersion !== null && !offered && <p className="rounded-xl border border-line-2 p-4 text-caption text-fg-2">{SUB_ACCOUNTS_UNAVAILABLE}</p>}
        {wallet !== null && offered && (
          <>
            <section aria-label="Your standing" className="rounded-xl border border-line-2 bg-ink-1 px-4 py-3">
              <h3 className="text-label tracking-caps text-fg-3 uppercase">Your standing</h3>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-caption">
                <div><dt className="text-fg-3">Volume tier</dt><dd className="mt-0.5 text-data text-fg">{standing === null ? DASH : `Tier ${standing.tier}`}</dd></div>
                <div><dt className="text-fg-3">Toxicity score</dt><dd className="mt-0.5 text-data text-fg">{toxicity?.score === undefined ? DASH : toxicity.score}</dd></div>
                <div><dt className="text-fg-3">Extra spread</dt><dd className="mt-0.5 text-data text-fg">{toxicity === undefined ? DASH : toxicity.tier > 0 ? `+${toxicity.addOnBps} ${toxicity.addOnBps === 1 ? "bp" : "bps"} on every trade` : "None"}</dd></div>
              </dl>
              <p className="mt-2 text-label leading-relaxed text-fg-3">{STANDING_NOTE}</p>
            </section>
            <Notice surface="accountRead" />
            {feed.status === "waiting" && feed.data === null && <p role="status" className="text-label leading-relaxed text-fg-3">Your accounts are not available at the moment. The app will try again automatically.</p>}
            {(feed.status === "failed" || feed.stale) && <p role="alert" className="text-label leading-relaxed text-ember">{feed.data === null ? "Your accounts could not be loaded." : "Your accounts could not be refreshed, so the figures shown may be out of date."} {feed.error ?? ""} The app will try again automatically.</p>}
            <ul aria-label="Your accounts" className="flex flex-col gap-3">
              {rows.map((row) => <AccountCard key={row.address} row={row} inUse={row.address === inUse} read={read} />)}
            </ul>
            <div className="grid items-start gap-4 lg:grid-cols-2">
              <OpenSubAccount />
              {rows.length > 1 && <TransferForm rows={rows} read={read} />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
