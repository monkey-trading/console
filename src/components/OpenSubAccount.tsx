"use client";

/** Opens the wallet's next sub-account with one wallet signature, naming the one it opens. */

import { useId, useRef, useState } from "react";

import { nextIndex } from "@/lib/accounts-view";
import { openSubAccount } from "@/lib/store/sub-account-actions";
import { MAX_SUB_ACCOUNTS, subAccountName } from "@/lib/sub-accounts";

import { useConsole, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";
import { useSignGate } from "./SignGate";

const BUTTON = "min-h-11 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";

export function OpenSubAccount() {
  const { subAccounts, busy } = useConsole();
  const { store } = useSession();
  const id = useId();
  const gate = useSignGate(`${id}-gate`);
  const index = nextIndex(subAccounts.owned);
  // Held from the press until the accounts read again lists what opened, so the next press asks for the next index.
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState("");
  // The index last opened: the control stays held until the accounts list it, even after the waiting gave up.
  const [opened, setOpened] = useState(-1);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby={`${id}-title`} className="rounded-xl border border-line-2 bg-ink-1 p-4">
      <h3 ref={heading} tabIndex={-1} id={`${id}-title`} className="text-label tracking-caps text-fg-3 uppercase">Open a sub-account</h3>
      {index === null ? (
        <p className="mt-3 text-caption leading-relaxed text-fg-2">You have {MAX_SUB_ACCOUNTS} sub-accounts, which is the most you can open.</p>
      ) : (
        <>
          <p className="mt-3 text-caption leading-relaxed text-fg-2">This opens {subAccountName(index)}. Your wallet asks for one signature.</p>
          <button type="button" aria-disabled={busy || pending || (index !== null && index <= opened) || !subAccounts.read || gate.blocked} aria-describedby={gate.describedBy} onClick={() => { if (busy || pending || (index !== null && index <= opened) || !subAccounts.read || gate.blocked || index === null) return; setPending(true); void openSubAccount(store).then((taken) => { setPending(false); if (taken) { setOpened(index); setDone(`${subAccountName(index)} opened.`); if (index + 1 >= MAX_SUB_ACCOUNTS) heading.current?.focus(); } }); }} className={`mt-3 ${BUTTON}`}>Open sub-account<span className="sr-only"> {subAccountName(index)}</span></button>
        </>
      )}
      {gate.note}
      <Notice surface="accounts" />
      <p role="status" className="sr-only">{done}</p>
    </section>
  );
}
