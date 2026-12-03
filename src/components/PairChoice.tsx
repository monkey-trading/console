"use client";

import Link from "next/link";

/** The deal ticket's choice between a single order and a pair of linked orders (from V99). */

const CHOICE = "min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow";

/** The choice between one order and a pair, under the ticket's heading, and, from V101, the way to an order in several markets. */
export function PairChoice({ pair, onChange, basket = false }: { pair: boolean; onChange: (pair: boolean) => void; basket?: boolean }) {
  return (
    <fieldset className="mt-5 grid grid-cols-2 gap-2">
      <legend className="sr-only">Order entry</legend>
      <button type="button" aria-pressed={!pair} onClick={() => onChange(false)} className={`${CHOICE} ${!pair ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>Single order</button>
      <button type="button" aria-pressed={pair} onClick={() => onChange(true)} className={`${CHOICE} ${pair ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>One cancels the other</button>
      {basket && <Link href="/basket" className="col-span-2 inline-flex min-h-11 items-center justify-center rounded border border-line-2 py-2.5 text-caption text-fg-2 hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0">Order several markets at once</Link>}
    </fieldset>
  );
}
