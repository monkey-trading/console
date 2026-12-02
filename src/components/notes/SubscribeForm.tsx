"use client";

/** Subscribes to the senior notes: the account's withdrawable cash, up to what the notes can still take. */

import { useId, useState } from "react";

import { withdrawableOf } from "@/lib/account-figures";
import type { NotesView } from "@/lib/engine/notes-types";
import { formatUsd } from "@/lib/fixed";
import { subscribeLimit, subscribeProblem } from "@/lib/notes-view";
import { parseAmount } from "@/lib/store/actions";
import { subscribeNotes } from "@/lib/store/notes-actions";
import { plainUsdc } from "@/lib/vault";

import { useConsole, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { AmountField } from "./AmountField";

/** What a subscription does, under its button. */
const SUBSCRIBE_NOTE = "Only cash you could withdraw can be subscribed, and it leaves your balance at once. You can request a redemption whenever none is already waiting, and it is paid after its notice period.";

/** The subscription form, for a connected account. `redeeming` is whether a redemption of its notes is waiting, and `full` whether the notes have no capacity left; each blocks a subscription. */
export function SubscribeForm({ view, redeeming, full }: { view: NotesView; redeeming: boolean; full: boolean }) {
  const { account, busy } = useConsole();
  const { store } = useSession();
  const [text, setText] = useState("");
  // From the press until the request is settled, which outlasts the wallet's busy state: a second press would sign a second subscription.
  const [pending, setPending] = useState(false);
  const [announce, setAnnounce] = useState("");
  const gate = useSignGate(`${useId()}-gate`);
  const limit = account ? subscribeLimit(withdrawableOf(account), view) : 0n;
  const value = parseAmount(text);
  const problem = subscribeProblem(value, text, limit);
  const blocked = full ? "The notes have no capacity at the moment, so no subscription can be accepted." : redeeming ? "You cannot subscribe while a redemption of your notes is waiting to be paid." : null;
  return (
    <AmountField
      title="Subscribe" label="Amount (USDC)" fill={`Max ${formatUsd(limit)}`} submit="Subscribe" notice={<Notice surface="notesSubscribe" />}
      text={text} problem={problem} blocked={blocked} gate={gate} busy={busy || pending} announce={announce}
      onText={(next) => { setText(next); setAnnounce(""); }} onFill={() => setText(plainUsdc(limit))}
      // A request clears only the field it was made from: an amount typed while it waited for the wallet stays.
      onSubmit={() => {
        if (value === null) return;
        setPending(true);
        setAnnounce("");
        void subscribeNotes(store, value).then((taken) => {
          if (!taken) return;
          setText((now) => (now === text ? "" : now));
          setAnnounce(`Subscribed ${formatUsd(value)} to senior notes.`);
        }).finally(() => setPending(false));
      }}
    >
      <p className="mt-2 text-label leading-relaxed text-fg-3">{SUBSCRIBE_NOTE}</p>
    </AmountField>
  );
}
