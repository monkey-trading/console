"use client";

/** What the deal ticket holds while a pair of linked orders is being set up: the choice, its shape, and the size and prices typed so far. */

import { useState } from "react";

import { absFixed, fixedToWire, type Fixed } from "@/lib/fixed";
import type { MarketModel } from "@/lib/models";
import type { PairDraft, PairShape } from "@/lib/pair";
import { startingSize, truncateToStep } from "@/lib/ticket";

/** The size a shape starts at: an exit takes the whole position, a breakout the market's smallest order. */
export function startingPairSize(market: MarketModel, shape: PairShape, held: Fixed): string {
  if (shape === "exit") {
    const whole = truncateToStep(absFixed(held));
    return whole > 0n ? fixedToWire(whole) : "";
  }
  return startingSize(market) ?? "";
}

export interface PairDraftState {
  /** Whether the ticket places a pair in place of a single order. */
  on: boolean;
  setOn: (on: boolean) => void;
  draft: PairDraft;
  chooseShape: (shape: PairShape) => void;
  setSize: (size: string) => void;
  setPrice: (leg: 0 | 1, text: string) => void;
  /** Clears what `sent` held, leaving what was changed while the wallet asked. */
  clearSent: (sent: PairDraft) => void;
}

/** The pair draft for `market`, whose position is `held`; the size follows the shape until the trader types one. */
export function usePairDraft(market: MarketModel | undefined, held: Fixed): PairDraftState {
  const [on, setOn] = useState(false);
  const [shape, setShape] = useState<PairShape>("breakout");
  // Null until the trader edits the field, so the size follows the market's minimum or the position as they move; "" is a field they cleared.
  const [typedSize, setTypedSize] = useState<string | null>(null);
  const [prices, setPrices] = useState<[string, string]>(["", ""]);
  const size = typedSize ?? (market === undefined ? "" : startingPairSize(market, shape, held));
  return {
    on, setOn,
    draft: { shape, size, prices },
    chooseShape: (next) => {
      setShape(next);
      setTypedSize(null);
      setPrices(["", ""]);
    },
    setSize: setTypedSize,
    setPrice: (leg, text) => setPrices((now) => (leg === 0 ? [text, now[1]] : [now[0], text])),
    clearSent: (sent) => {
      setTypedSize((now) => (now === sent.size ? null : now));
      setPrices((now) => [now[0] === sent.prices[0] ? "" : now[0], now[1] === sent.prices[1] ? "" : now[1]]);
    },
  };
}
