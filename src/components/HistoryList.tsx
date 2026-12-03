"use client";

/** The account's events from the node's history, newest first. */

import type { EngineEvent } from "@/lib/engine/types";
import { describeEvent } from "@/lib/messages";
import { emptySince, historyBeginsNote } from "@/lib/store/history-begins";
import { formatStamp } from "@/lib/time";

import { useConsole } from "./ConsoleProvider";

const KIND: Partial<Record<EngineEvent["type"], string>> = {
  fill: "Trade", close_out: "Close-out", deposited: "Deposit", withdrawal_approved: "Withdrawal", withdrawal_queued: "Withdrawal",
  withdrawal_queue_updated: "Withdrawal", withdrawal_rejected: "Withdrawal", order_rejected: "Order", order_cancelled: "Order",
  eligibility_attested: "Eligibility", eligibility_rejected: "Eligibility", financing: "Financing", bad_debt: "Close-out",
  position_levels_set: "Position", position_level_triggered: "Position", position_levels_removed: "Position", guaranteed_stop_filled: "Position",
  notes_subscribed: "Senior notes", notes_redemption_queued: "Senior notes", notes_redeemed: "Senior notes", notes_rejected: "Senior notes",
  sub_account_opened: "Sub-account", sub_account_rejected: "Sub-account", funds_transferred: "Transfer", funds_received: "Transfer", transfer_rejected: "Transfer",
  award_approved: "Bug bounty", award_paid: "Bug bounty",
};

export function HistoryList() {
  const { history, historyBegins: begins, markets, wallet } = useConsole();
  const symbolOf = (id: number) => markets.find((m) => m.id === id)?.symbol ?? `market ${id}`;
  const rows = history.flatMap((entry) => {
    const text = describeEvent(entry, symbolOf);
    return text === null ? [] : [{ entry, text }];
  });
  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-caption text-fg-3">{wallet ? (begins === null ? "You have no account history yet. Your trades, deposits and withdrawals will be listed here." : `${emptySince("history", begins)} Your trades, deposits and withdrawals will be listed here.`) : "Connect a wallet to view your account history."}</p>
      ) : (
        <ol>
          {rows.map(({ entry, text }) => (
            <li key={entry.cursor} className="grid grid-cols-1 gap-1 border-b border-line px-4 py-3 text-caption last:border-b-0 sm:grid-cols-[7.5rem_6.5rem_1fr] sm:gap-3">
              <time className="text-fg-3">{formatStamp(entry.ts)}</time>
              <span className="text-fg-2">{KIND[entry.type] ?? "Event"}</span>
              <span className={entry.type === "close_out" || entry.type.endsWith("rejected") || entry.type === "bad_debt" ? "text-ember" : "text-fg"}>{text}</span>
            </li>
          ))}
        </ol>
      )}
      {begins !== null && rows.length > 0 && <p className="px-4 py-3 text-label text-fg-3">{historyBeginsNote("history", begins)}</p>}
    </div>
  );
}
