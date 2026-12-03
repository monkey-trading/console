"use client";

/** The account's events from the node's history, newest first. */

import type { EngineEvent } from "@/lib/engine/types";
import { historyRows } from "@/lib/basket-history";
import { closeBasket } from "@/lib/store/basket-actions";
import { emptySince, historyBeginsNote } from "@/lib/store/history-begins";
import { formatStamp } from "@/lib/time";

import { useConsole, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";

const KIND: Partial<Record<EngineEvent["type"], string>> = {
  fill: "Trade", multi_order_accepted: "Trade", multi_order_rejected: "Order", close_out: "Close-out", deposited: "Deposit", withdrawal_approved: "Withdrawal", withdrawal_queued: "Withdrawal",
  withdrawal_queue_updated: "Withdrawal", withdrawal_rejected: "Withdrawal", order_rejected: "Order", order_cancelled: "Order",
  eligibility_attested: "Eligibility", eligibility_rejected: "Eligibility", financing: "Financing", bad_debt: "Close-out",
  position_levels_set: "Position", position_level_triggered: "Position", position_levels_removed: "Position", guaranteed_stop_filled: "Position",
  notes_subscribed: "Senior notes", notes_redemption_queued: "Senior notes", notes_redeemed: "Senior notes", notes_rejected: "Senior notes",
  sub_account_opened: "Sub-account", sub_account_rejected: "Sub-account", funds_transferred: "Transfer", funds_received: "Transfer", transfer_rejected: "Transfer",
};

export function HistoryList() {
  const { history, historyBegins: begins, markets, wallet, busy } = useConsole();
  const { store } = useSession();
  const symbolOf = (id: number) => markets.find((m) => m.id === id)?.symbol ?? `market ${id}`;
  const rows = historyRows(history, symbolOf);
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
              <span className={entry.type === "close_out" || entry.type.endsWith("rejected") || entry.type === "bad_debt" ? "text-ember" : "text-fg"}>{text}{closes !== null && <button type="button" disabled={busy} onClick={() => void closeBasket(store, closes)} className="ml-3 inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow disabled:text-fg-3 lg:min-h-0">Close these positions together</button>}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="px-4 has-[p]:pb-3"><Notice surface="basket" /></div>
      {begins !== null && rows.length > 0 && <p className="px-4 py-3 text-label text-fg-3">{historyBeginsNote("history", begins)}</p>}
    </div>
  );
}
