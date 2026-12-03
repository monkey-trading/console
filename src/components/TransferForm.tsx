"use client";

/** Moves cash between two of the wallet's accounts, chosen by name, in one wallet signature. */

import { useEffect, useId, useRef, useState } from "react";

import { maxAmount, transferProblem, type AccountRow } from "@/lib/accounts-view";
import { TRANSFER_NOTE } from "@/lib/accounts-words";
import { withdrawableOf } from "@/lib/account-figures";
import { formatFixedPlaces } from "@/lib/fixed";
import { parseAmount } from "@/lib/store/actions";
import { transferCash } from "@/lib/store/sub-account-actions";

import { AMOUNT_INPUT } from "./amount-input";
import { useConsole, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";
import { Select } from "./Select";
import { useSignGate } from "./SignGate";

const INPUT = "min-h-11 w-full min-w-0 rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const SUBMIT = "min-h-11 shrink-0 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";

/** The transfer form over `rows`, the wallet's accounts as the page lists them; the cash the source may send is the node's own figure for it, known once the page's read of the accounts (`read`) has landed. */
export function TransferForm({ rows, read }: { rows: readonly AccountRow[]; read: boolean }) {
  const { busy } = useConsole();
  const { store } = useSession();
  const id = useId();
  const gate = useSignGate(`${id}-gate`);
  const [fromPick, setFrom] = useState("");
  const [toPick, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [done, setDone] = useState("");
  // The whole draft, accounts and amount, as last seen: a transfer's completion clears it only if nothing has been changed since it was sent.
  const draft = useRef("");
  const current = `${fromPick}|${toPick}|${amount}`;
  useEffect(() => { draft.current = current; }, [current]);
  // The main account to begin with, and the first sub-account; a choice that is no longer an account of the wallet falls back to them.
  const source = rows.find((r) => r.address === fromPick) ?? rows[0];
  const target = rows.find((r) => r.address === toPick) ?? rows[1];
  const from = source?.address ?? "";
  const to = target?.address ?? "";
  const available = !read ? null : source?.account == null ? 0n : withdrawableOf(source.account);
  const value = parseAmount(amount);
  const problem = transferProblem(source, target, value, available);
  const ready = value !== null && available !== null && problem === null && !busy && !gate.blocked;
  const options = rows.map((r) => ({ value: r.address, label: r.name }));
  return (
    <section id="transfer" aria-labelledby={`${id}-title`} className="rounded-xl border border-line-2 bg-ink-1 p-4">
      <h3 id={`${id}-title`} className="text-label tracking-caps text-fg-3 uppercase">Transfer</h3>
      <form onSubmit={(event) => { event.preventDefault(); if (ready && value !== null && source !== undefined && target !== undefined) { const sent = `${fromPick}|${toPick}|${amount}`; const said = amount; setDone(""); void transferCash(store, source.address, target.address, value).then((moved) => { if (moved) { if (draft.current === sent) setAmount(""); setDone(`Transferred ${said} USDC from ${source.name} to ${target.name}.`); } }); } }}>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Select label="From" value={from} options={options} onChange={setFrom} />
          <Select label="To" value={to} options={options} onChange={setTo} />
        </div>
        <div className="mt-3 flex items-center justify-between text-caption text-fg-2">
          <label htmlFor={id}>Amount (USDC)</label>
          <button type="button" onClick={() => available !== null && setAmount(maxAmount(available))} className="inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">Max {available === null ? "—" : `$${formatFixedPlaces(available, 2)}`}</button>
        </div>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row">
          <input {...AMOUNT_INPUT} id={id} value={amount} inputMode="decimal" maxLength={24} onChange={(event) => setAmount(event.target.value)} className={INPUT} />
          <button type="submit" aria-disabled={!ready} aria-describedby={gate.describedBy} className={SUBMIT}>Transfer</button>
        </div>
        <p className="mt-2 text-label leading-relaxed text-fg-3">{TRANSFER_NOTE}</p>
        {gate.note}
        <Notice surface="transfer" />
        <p role="status" className="sr-only">{done}</p>
        {amount.trim() !== "" && value === null && <p className="mt-2 text-label text-ember">Enter the amount in digits, using a decimal point if needed, for example 1250.50.</p>}
        {problem !== null && (value !== null || source?.address === target?.address) && <p className="mt-2 text-label text-ember">{problem}</p>}
      </form>
    </section>
  );
}
