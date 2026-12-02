"use client";

/** Queues a redemption of part or all of the account's notes. */

import { useId, useState } from "react";

import { formatUsd } from "@/lib/fixed";
import { redeemProblem, takesWhole, type HoldingModel } from "@/lib/notes-view";
import { parseAmount } from "@/lib/store/actions";
import { redeemNotes } from "@/lib/store/notes-actions";
import { plainUsdc } from "@/lib/vault";

import { useConsole, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { AmountField } from "./AmountField";

/** What a redemption pays, under its button. */
const REDEEM_NOTE = "A redemption is paid after its notice period, at the value of your notes on the day it is paid. It pays nothing if the notes are worth nothing on that day.";

/** The redemption form for `holding`. An amount of at least the whole claim redeems all of it, with the coupon it earns while it waits. */
export function RedeemForm({ holding }: { holding: HoldingModel }) {
  const { busy } = useConsole();
  const { store } = useSession();
  const [text, setText] = useState("");
  const gate = useSignGate(`${useId()}-gate`);
  const value = parseAmount(text);
  const problem = redeemProblem(value, text, holding.claim);
  const blocked = holding.redeeming > 0n ? "A redemption of your notes is already waiting to be paid. You can request another once it has been paid." : null;
  return (
    <AmountField
      title="Redeem" label="Amount of your claim (USDC)" fill={`All ${formatUsd(holding.claim)}`} submit="Request redemption" notice={<Notice surface="notesRedeem" />}
      text={text} problem={problem} blocked={blocked} gate={gate} busy={busy}
      onText={setText} onFill={() => setText(plainUsdc(holding.claim))}
      onSubmit={() => { if (value !== null) void redeemNotes(store, takesWhole(value, holding.claim) ? holding.claim : value, takesWhole(value, holding.claim)).then((taken) => taken && setText("")); }}
    >
      <p className="mt-2 text-label leading-relaxed text-fg-3">{REDEEM_NOTE}</p>
    </AmountField>
  );
}
