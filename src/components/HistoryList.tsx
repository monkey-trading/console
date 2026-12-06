"use client";

/** The account's events from the node's history, newest first; an overnight financing line opens a check of its charges. */

import { useState } from "react";

import type { EngineEvent } from "@/lib/engine/types";
import { closeProblem, historyRows } from "@/lib/basket-history";
import { seqOfCursor } from "@/lib/financing-check";
import { closeBasket } from "@/lib/store/basket-actions";
import { emptySince, historyBeginsNote } from "@/lib/store/history-begins";
import { actingAddress } from "@/lib/sub-accounts";
import { formatStamp } from "@/lib/time";

import { useConsole, useSession } from "./ConsoleProvider";
import { FinancingCheck } from "./FinancingCheck";
import { Notice } from "./Notice";

const KIND: Partial<Record<EngineEvent["type"], string>> = {
  fill: "Trade", multi_order_accepted: "Trade", multi_order_rejected: "Order", close_out: "Close-out", deposited: "Deposit", withdrawal_approved: "Withdrawal", withdrawal_queued: "Withdrawal",
  withdrawal_queue_updated: "Withdrawal", withdrawal_rejected: "Withdrawal", order_rejected: "Order", order_cancelled: "Order",
  eligibility_attested: "Eligibility", eligibility_rejected: "Eligibility", financing: "Financing", bad_debt: "Close-out",
  position_levels_set: "Position", position_level_triggered: "Position", position_levels_removed: "Position", guaranteed_stop_filled: "Position",
  notes_subscribed: "Senior notes", notes_redemption_queued: "Senior notes", notes_redeemed: "Senior notes", notes_rejected: "Senior notes",
  sub_account_opened: "Sub-account", sub_account_rejected: "Sub-account", funds_transferred: "Transfer", funds_received: "Transfer", transfer_rejected: "Transfer",
  award_approved: "Bug bounty", award_paid: "Bug bounty", binary_filled: "Bet", binary_payout: "Bet",
};

const CHECK = "mt-1 min-h-11 text-left text-caption text-fg-2 underline hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0";

export function HistoryList() {
  const state = useConsole();
  const { history, historyBegins: begins, markets, wallet, busy } = state;
  const { store } = useSession();
  const account = actingAddress(state);
  // The financing line whose check is open, by its cursor; one at a time.
  const [checking, setChecking] = useState<string | null>(null);
  const symbolOf = (id: number) => markets.find((m) => m.id === id)?.symbol ?? `market ${id}`;
  const rows = historyRows(history, symbolOf);
  const held = new Map((state.account?.positions ?? []).map((p) => [p.market, p.qty] as const));
  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-caption text-fg-3">{wallet ? (begins === null ? "You have no account history yet. Your trades, deposits and withdrawals will be listed here." : `${emptySince("history", begins)} Your trades, deposits and withdrawals will be listed here.`) : "Connect a wallet to view your account history."}</p>
      ) : (
        <ol>
          {rows.map(({ entry, text, closes }) => (
            <li key={entry.cursor} className="grid grid-cols-1 gap-1 border-b border-line px-4 py-3 text-caption last:border-b-0 sm:grid-cols-[7.5rem_6.5rem_1fr] sm:gap-3">
              <time className="text-fg-3">{formatStamp(entry.ts)}</time>
              <span className="text-fg-2">{KIND[entry.type] ?? "Event"}</span>
              <div>
                <span className={entry.type === "close_out" || entry.type.endsWith("rejected") || entry.type === "bad_debt" ? "text-ember" : "text-fg"}>{text}</span>
                {closes !== null && closeProblem(closes, held) !== null && <span className="mt-1 block text-label text-fg-3">{closeProblem(closes, held)}</span>}
                {closes !== null && closeProblem(closes, held) === null && <button type="button" disabled={busy} onClick={() => void closeBasket(store, closes)} className="ml-3 inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow disabled:text-fg-3 lg:min-h-0">Close these positions together</button>}
                {entry.type === "financing" && account !== null && seqOfCursor(entry.cursor) !== null && (
                  <>
                    <button type="button" aria-expanded={checking === entry.cursor} aria-controls={`check-${entry.cursor}`} onClick={() => setChecking(checking === entry.cursor ? null : entry.cursor)} className={`block ${CHECK}`}>
                      {checking === entry.cursor ? "Hide the check" : "Check this charge"}
                    </button>
                    {checking === entry.cursor && <FinancingCheck id={`check-${entry.cursor}`} account={account} seq={seqOfCursor(entry.cursor) ?? 0} symbolOf={symbolOf} />}
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="px-4 has-[p]:pb-3"><Notice surface="basket" /></div>
      {begins !== null && rows.length > 0 && <p className="px-4 py-3 text-label text-fg-3">{historyBeginsNote("history", begins)}</p>}
    </div>
  );
}
