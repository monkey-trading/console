"use client";

/** The pair's two prices and its size, each with what stops it. */

import { useId } from "react";

import type { MarketModel } from "@/lib/models";
import type { PairCheck, PairDraft } from "@/lib/pair";
import { PAIR_STOP_NOTE } from "@/lib/pair-words";
import { contractUnit } from "@/lib/ticket";

import { AMOUNT_INPUT } from "./amount-input";

const INPUT = "mt-1 min-h-11 w-full rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow aria-invalid:border-ember";
const LEGS = [0, 1] as const;

/** The pair's two prices and its size, each with what stops it. A price field left empty is prompted for, not refused. */
export function PairInputs({ market, draft, check, onSize, onPrice }: { market: MarketModel; draft: PairDraft; check: PairCheck; onSize: (size: string) => void; onPrice: (leg: 0 | 1, text: string) => void }) {
  const id = useId();
  const prompting = (leg: 0 | 1) => draft.prices[leg].trim() === "";
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-2">
        {LEGS.map((n) => (
          <div key={check.legs[n].name}>
            <label htmlFor={`${id}-price-${n}`} className="block text-caption text-fg-2">{check.legs[n].name} price</label>
            <input {...AMOUNT_INPUT} id={`${id}-price-${n}`} value={draft.prices[n]} inputMode="decimal" maxLength={24} aria-invalid={check.priceProblems[n] !== null && !prompting(n)} aria-describedby={`${id}-problems`} onChange={(event) => onPrice(n, event.target.value)} className={INPUT} />
          </div>
        ))}
      </div>
      <div className="mt-4">
        <label htmlFor={`${id}-size`} className="block text-caption text-fg-2">Size (contracts)</label>
        <input {...AMOUNT_INPUT} id={`${id}-size`} value={draft.size} inputMode="decimal" maxLength={24} aria-invalid={check.sizeProblems.length > 0 && draft.size.trim() !== ""} aria-describedby={`${id}-size-note ${id}-problems`} onChange={(event) => onSize(event.target.value)} className={INPUT} />
        <p id={`${id}-size-note`} className="mt-1 text-label text-fg-3">
          1 contract = 1 {contractUnit(market)} · Both orders are for the size entered here
        </p>
      </div>
      <p className="mt-2 text-label leading-relaxed text-fg-3">{PAIR_STOP_NOTE}</p>
      {/* Only each problem's first sentence is read out as the market moves, since the rest names the market price. */}
      <p role="status" className="sr-only">{[...check.sizeProblems, ...check.priceProblems].flatMap((p) => (p === null ? [] : [p.split(/(?<=\.)\s/)[0] ?? p])).join(" ")}</p>
      <div id={`${id}-problems`} className="space-y-1 text-label leading-relaxed text-ember">
        {check.sizeProblems.map((p) => <p key={p} className={`mt-1 ${draft.size.trim() === "" ? "text-fg-3" : ""}`}>{p}</p>)}
        {LEGS.map((n) => {
          const problem = check.priceProblems[n];
          return problem === null ? null : <p key={check.legs[n].name} className={`mt-1 ${prompting(n) ? "text-fg-3" : ""}`}>{problem}</p>;
        })}
      </div>
    </>
  );
}
