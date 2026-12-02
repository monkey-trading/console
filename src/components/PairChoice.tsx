"use client";

/** The deal ticket's choice between a single order and a pair of linked orders (from V99). */

const CHOICE = "min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow";

/** The choice between one order and a pair, under the ticket's heading. */
export function PairChoice({ pair, onChange }: { pair: boolean; onChange: (pair: boolean) => void }) {
  return (
    <fieldset className="mt-5 grid grid-cols-2 gap-2">
      <legend className="sr-only">Order entry</legend>
      <button type="button" aria-pressed={!pair} onClick={() => onChange(false)} className={`${CHOICE} ${!pair ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>Single order</button>
      <button type="button" aria-pressed={pair} onClick={() => onChange(true)} className={`${CHOICE} ${pair ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>One cancels the other</button>
    </fieldset>
  );
}
