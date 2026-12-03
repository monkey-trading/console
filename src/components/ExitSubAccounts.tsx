"use client";

/** The sub-accounts the vault's exit pays at their own addresses: each one's proof, claim and USDC, with the actions that bring it to the wallet (monkey-trading/console#571). */

import { useId } from "react";

import { claimSubAccountExit, registerSubAccountExit, sweepSubAccount } from "@/lib/store/exit-accounts-actions";
import { subExitUnfound, subExitView, type SubExitActionKind } from "@/lib/store/exit-accounts-view";

import { useConsole, useSession } from "./ConsoleProvider";

const BUTTON = "inline-flex min-h-11 cursor-pointer items-center rounded border border-line-2 px-3 py-2 text-caption text-fg-2 hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 lg:min-h-0";

export function ExitSubAccounts() {
  const { exit, busy } = useConsole();
  const { store } = useSession();
  const title = useId();
  const entries = subExitView(exit);
  const unfound = subExitUnfound(exit);
  if (unfound !== null) return <p role="status" className="border-t border-line-2 pt-3 text-caption leading-relaxed text-amber">{unfound}</p>;
  if (entries.length === 0) return null;
  const run = (kind: SubExitActionKind, account: string) => {
    if (busy) return;
    if (kind === "register") void registerSubAccountExit(store, account);
    else if (kind === "claim") void claimSubAccountExit(store, account);
    else void sweepSubAccount(store, account);
  };
  return (
    <div role="group" aria-labelledby={title} className="space-y-3 border-t border-line-2 pt-3">
      <h4 id={title} className="text-label tracking-caps text-fg-2 uppercase">Your sub-accounts</h4>
      <p className="text-caption leading-relaxed text-fg-3">The vault pays each sub-account at its own address. Register and claim each one, then move its USDC to your wallet.</p>
      {entries.map((entry) => (
        <div key={entry.account} className="space-y-1">
          <p className="text-caption text-fg-1">{entry.name}</p>
          {entry.lines.map((line) => <p key={line} className="text-caption leading-relaxed text-fg-2">{line}</p>)}
          {entry.actions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {entry.actions.map((action) => <button key={action.kind} type="button" aria-disabled={busy} onClick={() => run(action.kind, entry.account)} className={BUTTON}>{action.label}</button>)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
