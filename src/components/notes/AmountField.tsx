"use client";

/** One amount form of the notes page: a labelled amount with a button that fills the most it may be, a submit button, and the problems and refusals under it. */

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { AMOUNT_INPUT } from "../amount-input";

const INPUT = "min-h-11 w-full min-w-0 rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const SUBMIT = "min-h-11 shrink-0 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";

/** What the form shows: its labels, the typed text and the problem with it, and what pressing the buttons does. */
export interface AmountFieldProps {
  title: string;
  label: string;
  /** The text of the button that fills the most the amount may be, such as `Max $300.00`. */
  fill: string;
  submit: string;
  /** The refusal and the wallet's request, where the control is. */
  notice: ReactNode;
  text: string;
  problem: string | null;
  /** Why the form cannot be used now, or null; the button stays focusable and says so, as the console's other forms do. */
  blocked: string | null;
  /** The gate's reason signing is unavailable, as `useSignGate` words it. */
  gate: { blocked: boolean; describedBy: string | undefined; note: ReactNode };
  busy: boolean;
  /** What a screen reader is told once a request is taken, which the screen shows by its figures alone; empty until then. */
  announce: string;
  onText: (text: string) => void;
  onFill: () => void;
  onSubmit: () => void;
  children?: ReactNode;
}

/** An amount form: the same controls, hints and refusals for subscribing and for redeeming. */
export function AmountField({ title, label, fill, submit, notice, text, problem, blocked, gate, busy, announce, onText, onFill, onSubmit, children }: AmountFieldProps) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  // Removed while it holds focus, as the page's figures can make it, the panel around it takes the focus, so the user's place is not dropped to the top of the page.
  useLayoutEffect(() => {
    const node = section.current;
    return () => {
      if (node !== null && node.contains(document.activeElement)) node.closest<HTMLElement>("[data-focus-home]")?.focus();
    };
  }, []);
  const reason = `${id}-reason`;
  const problemId = `${id}-problem`;
  // The submit button names why it is dimmed, and the field names what is wrong with its amount.
  const describing = [blocked === null ? gate.describedBy : reason, problem === null ? undefined : problemId].filter((name) => name !== undefined).join(" ") || undefined;
  const ready = text.trim() !== "" && problem === null && blocked === null && !busy && !gate.blocked;
  return (
    <section ref={section} aria-labelledby={`${id}-title`} className="border-t border-line p-3 first:border-t-0">
      <h4 id={`${id}-title`} className="text-label tracking-caps text-fg-3 uppercase">{title}</h4>
      <form onSubmit={(event) => { event.preventDefault(); if (ready) onSubmit(); }}>
        <div className="mt-3 flex items-center justify-between text-caption text-fg-2">
          <label htmlFor={id}>{label}</label>
          <button type="button" onClick={onFill} className="inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow lg:min-h-6">{fill}</button>
        </div>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row">
          <input {...AMOUNT_INPUT} id={id} value={text} inputMode="decimal" maxLength={24} aria-invalid={problem !== null} aria-describedby={problem === null ? undefined : problemId} onChange={(event) => onText(event.target.value)} className={INPUT} />
          <button type="submit" aria-disabled={!ready} aria-describedby={describing} className={SUBMIT}>{submit}</button>
        </div>
        <p role="status" className="sr-only">{announce}</p>
        {children}
        {blocked !== null && <p id={reason} className="mt-2 text-label leading-relaxed text-fg-3">{blocked}</p>}
        {gate.note}
        {notice}
        {problem !== null && <p id={problemId} className="mt-2 text-label text-ember">{problem}</p>}
      </form>
    </section>
  );
}
