"use client";

/** One question: its text, a Yes and a No button with the price a contract costs, why it cannot be bet on when it cannot, and the ticket under it once a side is chosen. */

import { useId } from "react";

import type { BetExpiry, BetSide, BetStrike } from "@/lib/bets";
import type { Fixed } from "@/lib/fixed";
import { sideOffer, type SideOffer } from "@/lib/bet-ticket";
import { betQuestion, contractsOf, formatBetPrice, untradableText } from "@/lib/bet-words";

import { useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { BetTicket } from "./BetTicket";

const SIDE = "flex min-h-11 flex-col items-center justify-center rounded border px-2 py-1.5 text-caption focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-fg-3 lg:min-h-0";

/** What a row shows: the question, its expiry, whether its prices have stopped updating, and which side, if either, is chosen. */
interface BetRowProps {
  strike: BetStrike;
  underlying: string;
  expiry: BetExpiry;
  stale: boolean;
  /** The underlying's slippage limit, which bounds a bet's order; null until the markets are read. */
  boundBps: number | null;
  /** What the account holds in the question, yes positive and no negative, a fill the read does not show yet included; null while an order on it may have run with no answer. */
  held: Fixed | null;
  /** Whether the last Buy was sent from this question, whose refusal and wallet request show under it. */
  sent: boolean;
  /** Whether a Buy is under way, from any question. */
  sending: boolean;
  chosen: BetSide | null;
  onChoose: (side: BetSide | null) => void;
  onSend: () => void;
  /** A Buy answered, with what a screen reader is told. */
  onAnswered: (said: string) => void;
}

/** A question's row in the list. */
export function BetRow({ strike, underlying, expiry, stale, boundBps, held, sent, sending, chosen, onChoose, onSend, onAnswered }: BetRowProps) {
  const id = useId();
  const { store } = useSession();
  const offers: Record<BetSide, SideOffer> = { yes: sideOffer(strike, "yes", held, underlying), no: sideOffer(strike, "no", held, underlying) };
  const why = strike.reason !== null ? untradableText(strike.reason, underlying) : null;
  const sideButton = (side: BetSide) => {
    const offer = offers[side];
    const prices = side === "yes" ? strike.yes : strike.no;
    const on = chosen === side;
    return (
      <button
        type="button" aria-pressed={on} aria-describedby={`${id}-question${offer.open ? "" : ` ${id}-${side}-why`}`}
        onClick={() => {
          if (!offer.open && !on) return;
          store.clearNotice("bet");
          onChoose(on ? null : side);
        }}
        aria-disabled={!offer.open && !on}
        className={`${SIDE} ${on ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg hover:border-edge"}`}
      >
        <span>{side === "yes" ? "Yes" : "No"}</span>
        {/* The price moves every second, so a screen reader reads it from the ticket rather than on every change here. */}
        <span aria-hidden="true" className="tabular-nums">{prices === null ? "—" : formatBetPrice(prices.ask)}</span>
      </button>
    );
  };
  return (
    <li className="border-b border-line py-2 last:border-b-0">
      <div className="grid grid-cols-2 gap-2 px-2 sm:grid-cols-[minmax(0,1fr)_6.5rem_6.5rem] sm:items-center">
        <div className="col-span-2 sm:col-span-1">
          <p id={`${id}-question`} className="text-data text-fg">{betQuestion(underlying, strike.strike, expiry.expiryMs)}</p>
          {held !== null && held !== 0n && <p className="text-label text-glow">You hold {contractsOf(held > 0n ? held : -held, held > 0n ? "yes" : "no")} on this question.</p>}
          {why !== null && <p className="text-label leading-relaxed text-fg-3">{why}</p>}
        </div>
        {sideButton("yes")}
        {sideButton("no")}
      </div>
      {/* Each side's reason is named by its button, and shown only where the row's own reason does not already say it. */}
      {(["yes", "no"] as const).map((side) => {
        const offer = offers[side];
        // The same reason for both sides, as while the last fill is recorded, is said once.
        if (offer.open) return null;
        const yes = offers.yes;
        const repeated = side === "no" && !yes.open && yes.why === offer.why;
        return <p key={side} id={`${id}-${side}-why`} hidden={why !== null || repeated} className="px-2 text-label leading-relaxed text-fg-3">{offer.why}</p>;
      })}
      {chosen !== null && <BetTicket strike={strike} side={chosen} offer={offers[chosen]} underlying={underlying} expiry={expiry} stale={stale} boundBps={boundBps} sending={sending} onSend={onSend} onAnswered={onAnswered} />}
      {/* Mounted from the press, before any answer, so a refusal is announced; it stays with the question when its ticket closes. */}
      {sent && <div className="px-2"><Notice surface="bet" /></div>}
    </li>
  );
}
