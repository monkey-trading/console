"use client";

/** Queues a redemption of part or all of the account's notes. */

import { useId, useState } from "react";

import { formatUsd } from "@/lib/fixed";
import { EMPTY_REDEEM, redeemDraftProblem, redeemRequestOf, wholeDraft, type HoldingModel, type RedeemDraft } from "@/lib/notes-view";
import { parseAmount } from "@/lib/store/actions";
import { redeemNotes } from "@/lib/store/notes-actions";

import { useConsole, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { AmountField } from "./AmountField";

/** What a redemption pays, under its button. */
const REDEEM_NOTE = "A redemption is paid once its notice period has run and the house has the cash to pay it, at the value of your notes on the day it is paid. It pays nothing if the notes are worth nothing on that day.";

/** The redemption form for `holding`. An amount of at least the whole claim redeems all of it, with the coupon it earns while it waits. */
export function RedeemForm({ holding }: { holding: HoldingModel }) {
  const { busy } = useConsole();
  const { store } = useSession();
  const [draft, setDraft] = useState<RedeemDraft>(EMPTY_REDEEM);
  // From the press until the request is settled, which outlasts the wallet's busy state: a second press would sign a second request.
  const [pending, setPending] = useState(false);
  const [announce, setAnnounce] = useState("");
  const gate = useSignGate(`${useId()}-gate`);
  const value = parseAmount(draft.text);
  const problem = redeemDraftProblem(draft, value, holding.claim);
  const request = redeemRequestOf(draft, value, holding.claim);
  const blocked = holding.redeeming > 0n ? "A redemption of your notes is already waiting to be paid. You can request another once it has been paid." : null;
  return (
    <AmountField
      title="Redeem" label="Amount of your claim (USDC)" fill={`All ${formatUsd(holding.claim)}`} submit="Request redemption" notice={<Notice surface="notesRedeem" />}
      text={draft.text} problem={problem} blocked={blocked} gate={gate} busy={busy || pending} announce={announce}
      onText={(text) => { setDraft({ text, whole: false }); setAnnounce(""); }} onFill={() => setDraft(wholeDraft(holding.claim))}
      // A request clears only the field it was made from: an amount typed while it waited for the wallet stays.
      onSubmit={() => {
        if (request === null) return;
        setPending(true);
        setAnnounce("");
        void redeemNotes(store, request.amount, request.whole).then((taken) => {
          if (!taken) return;
          setDraft((now) => (now.text === draft.text && now.whole === draft.whole ? EMPTY_REDEEM : now));
          setAnnounce(request.whole ? "Redemption of your whole holding requested. The holding shows when it is due." : `Redemption of ${formatUsd(request.amount)} requested. The holding shows when it is due.`);
        }).finally(() => setPending(false));
      }}
    >
      <p className="mt-2 text-label leading-relaxed text-fg-3">{REDEEM_NOTE}</p>
    </AmountField>
  );
}
