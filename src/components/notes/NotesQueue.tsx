"use client";

/** The redemptions waiting to be paid, in the order they are paid. */

import type { NotesView } from "@/lib/engine/notes-types";
import { fixedFromWire, formatUsd } from "@/lib/fixed";
import { formatDue } from "@/lib/notes-view";
import { shortHex } from "@/lib/format";

import { Panel, Quiet } from "../house/Panel";

/** The queue the read lists, with the reader's own place marked. `address` is the connected account, or null. */
export function NotesQueue({ view, address, className }: { view: NotesView; address: string | null; className?: string }) {
  const mine = address?.toLowerCase();
  return (
    <Panel title="Redemption queue" tip="Redemptions are paid in the order they were requested, once their notice has run, while the house has cash to pay them. A redemption that cannot yet be paid waits, with the requests behind it." className={className}>
      {view.queue.length === 0 ? (
        <Quiet>No redemptions are waiting to be paid.</Quiet>
      ) : (
        <div role="region" aria-label="Redemption queue" tabIndex={0} className="max-h-72 max-w-full overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
          <table className="w-full border-collapse">
            <caption className="sr-only">Redemptions waiting to be paid, in the order they are paid</caption>
            <thead>
              <tr>
                <th scope="col" className="py-1 text-left text-label font-normal tracking-caps text-fg-3 uppercase">Account</th>
                <th scope="col" className="py-1 text-right text-label font-normal tracking-caps text-fg-3 uppercase">Amount</th>
                <th scope="col" className="py-1 text-right text-label font-normal tracking-caps text-fg-3 uppercase">Due</th>
              </tr>
            </thead>
            <tbody>
              {view.queue.map((entry) => (
                <tr key={entry.ticket} className="border-t border-line text-caption">
                  <th scope="row" className="py-1 text-left font-normal text-fg-2">{shortHex(entry.account)}{entry.account.toLowerCase() === mine ? " (you)" : ""}</th>
                  <td className="py-1 text-right tabular-nums text-fg">{formatUsd(fixedFromWire(entry.amount))}{entry.whole ? " (whole holding)" : ""}</td>
                  <td className="py-1 text-right tabular-nums text-fg-2">{formatDue(entry.due)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view.queued > view.queue.length && <p className="text-label text-fg-3">The first {view.queue.length} of {view.queued} redemptions are listed.</p>}
    </Panel>
  );
}
