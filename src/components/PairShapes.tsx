"use client";

/** The pair's shape and what it places. */

import { useId } from "react";

import { formatFixedPlaces } from "@/lib/fixed";
import type { PairShape } from "@/lib/pair";
import { BREAKOUT_NOTE, EXIT_NOTE, NO_POSITION_NOTE } from "@/lib/pair-words";

const LEGS_SHAPES: readonly (readonly [PairShape, string])[] = [["breakout", "Breakout"], ["exit", "Exit"]];

/** The pair's shape, with what it places said under it. An exit needs a position in the market to exit. */
export function PairShapes({ shape, onShape, held, symbol }: { shape: PairShape; onShape: (shape: PairShape) => void; held: bigint; symbol: string }) {
  const id = useId();
  const unavailable = shape === "exit" && held === 0n;
  return (
    <div className="mt-4">
      <div role="radiogroup" aria-label="Type of pair" aria-describedby={`${id}-note`} className="grid grid-cols-2 gap-2">
        {LEGS_SHAPES.map(([value, label]) => (
          <label key={value} className={`flex min-h-11 items-center justify-center rounded border py-2.5 text-caption has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-glow lg:min-h-0 ${shape === value ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>
            <input type="radio" name={`${id}-shape`} checked={shape === value} onChange={() => onShape(value)} className="sr-only" />
            {label}
          </label>
        ))}
      </div>
      <p id={`${id}-note`} className="mt-2 text-label leading-relaxed text-fg-3">{unavailable ? NO_POSITION_NOTE : shape === "breakout" ? BREAKOUT_NOTE : EXIT_NOTE}</p>
      {shape === "exit" && held !== 0n && <p className="mt-1 text-label text-fg-2">{`Your ${symbol} position is ${held > 0n ? "long" : "short"} ${formatFixedPlaces(held < 0n ? -held : held, 6)} contracts.`}</p>}
    </div>
  );
}
