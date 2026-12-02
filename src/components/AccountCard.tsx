"use client";

/** One of the wallet's accounts on the Accounts page: its figures, a close-out warning when it is near its level, and the button that makes the terminal act for it. */

import { cardFigures, nearCloseout, type AccountRow } from "@/lib/accounts-view";
import { CLOSEOUT_NOTE, UNFUNDED_NOTE } from "@/lib/accounts-words";
import { shortHex } from "@/lib/format";
import { chooseAccount } from "@/lib/store/acting";
import { MAIN_NAME } from "@/lib/sub-accounts";

import { useSession } from "./ConsoleProvider";

/** The card of `row`; `inUse` marks the account the terminal acts for now, and `read` says whether the page's read of the accounts has landed. */
export function AccountCard({ row, inUse, read }: { row: AccountRow; inUse: boolean; read: boolean }) {
  const { store } = useSession();
  const warn = nearCloseout(row.account);
  return (
    <li className="overflow-hidden rounded-xl border border-line-2 bg-line">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-ink-1 px-4 py-3">
        <h4 className="text-label tracking-caps text-fg uppercase">{row.name} <span className="ml-1 text-fg-3 normal-case tracking-normal">{row.name === MAIN_NAME ? "" : shortHex(row.address)}</span></h4>
        {inUse ? (
          <span className="text-caption text-glow">In use</span>
        ) : (
          <button type="button" onClick={() => chooseAccount(store, row.name === MAIN_NAME ? null : row.address)} className="min-h-11 rounded border border-edge px-3 py-2 text-caption text-fg hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">
            Use<span className="sr-only"> {row.name}</span>
          </button>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-px sm:grid-cols-3 lg:grid-cols-6">
        {cardFigures(row.account).map(([label, value]) => (
          <div key={label} className="bg-ink-1 px-4 py-3">
            <dt className="text-label tracking-caps text-fg-3 uppercase">{label}</dt>
            <dd className="mt-1 break-all text-data text-fg">{read ? value : "—"}</dd>
          </div>
        ))}
      </dl>
      {read && row.account === null && row.name !== MAIN_NAME && <p className="bg-ink-1 px-4 pb-3 text-label leading-relaxed text-fg-3">{UNFUNDED_NOTE}</p>}
      {warn && <p role="status" className="bg-ink-1 px-4 pb-3 text-label leading-relaxed text-ember">{CLOSEOUT_NOTE}</p>}
    </li>
  );
}
