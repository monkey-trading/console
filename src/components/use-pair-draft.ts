"use client";

/** What the deal ticket holds while a pair of linked orders is being set up: the choice, its shape, and the size and prices typed so far. */

import { useState } from "react";

import type { Fixed } from "@/lib/fixed";
import type { MarketModel } from "@/lib/models";
import { afterSend, startingPairSize, type PairDraft, type PairShape, type PairTyped } from "@/lib/pair";

export interface PairDraftState {
  /** Whether the ticket places a pair in place of a single order. */
  on: boolean;
  setOn: (on: boolean) => void;
  draft: PairDraft;
  /** The shape's epoch, which a send hands back to `clearSent`. */
  epoch: number;
  chooseShape: (shape: PairShape) => void;
  setSize: (size: string) => void;
  setPrice: (leg: 0 | 1, text: string) => void;
  /** Clears what `sent` held, leaving what was changed while the wallet asked and anything typed for another shape. */
  clearSent: (sent: PairDraft, epoch: number) => void;
}

/** The pair draft for `market`, whose position is `held`; the size follows the shape and the prices until the trader types one. */
export function usePairDraft(market: MarketModel | undefined, held: Fixed): PairDraftState {
  const [on, setOn] = useState(false);
  const [typed, setTyped] = useState<PairTyped>({ shape: "breakout", epoch: 0, size: null, prices: ["", ""] });
  const size = typed.size ?? (market === undefined ? "" : startingPairSize(market, typed.shape, held, typed.prices));
  return {
    on, setOn,
    draft: { shape: typed.shape, size, prices: typed.prices },
    epoch: typed.epoch,
    chooseShape: (shape) => setTyped((now) => ({ shape, epoch: now.epoch + 1, size: null, prices: ["", ""] })),
    setSize: (text) => setTyped((now) => ({ ...now, size: text })),
    setPrice: (leg, text) => setTyped((now) => ({ ...now, prices: leg === 0 ? [text, now.prices[1]] : [now.prices[0], text] })),
    clearSent: (sent, epoch) => setTyped((now) => afterSend(now, sent, epoch)),
  };
}
