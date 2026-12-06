"use client";

/** The ticket under a question: whole contracts of the side chosen, what they cost and pay, and Buy, at the price shown. */

import { useEffect, useId, useRef, useState } from "react";

import { withdrawableOf } from "@/lib/account-figures";
import { betOrder, checkBet, type BetExpiry, type BetSide, type BetStrike } from "@/lib/bets";
import type { SideOffer } from "@/lib/bet-ticket";
import { describeBetProblem, describeBetRequest, formatBetPrice, formatContracts } from "@/lib/bet-words";
import { formatUsd } from "@/lib/fixed";
import { placeBet } from "@/lib/store/bet-actions";

import { useConsole, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { AMOUNT_INPUT } from "../amount-input";

const INPUT = "min-h-11 w-full min-w-0 rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const SUBMIT = "min-h-11 shrink-0 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";

/** What the ticket is for: the question and the side chosen, the side's offer now, and whether the prices have stopped updating. */
interface BetTicketProps {
  strike: BetStrike;
  side: BetSide;
  offer: SideOffer;
  underlying: string;
  expiry: BetExpiry;
  stale: boolean;
}

/** A question's ticket. */
export function BetTicket({ strike, side, offer, underlying, expiry, stale }: BetTicketProps) {
  const id = useId();
  const { store } = useSession();
  const { account, wallet, busy } = useConsole();
  const [text, setText] = useState("1");
  const [pending, setPending] = useState(false);
  const [announce, setAnnounce] = useState("");
  const gate = useSignGate(`${id}-gate`);
  const input = useRef<HTMLInputElement>(null);
  // The ticket opens on the side chosen, so its contracts are where the keyboard goes next.
  useEffect(() => {
    input.current?.focus();
  }, [side]);
  const named = side === "yes" ? "Yes" : "No";
  const price = offer.open ? offer.price : null;
  const check = price === null ? null : checkBet(text, price, offer.open ? offer.capacity : null, account === null ? null : withdrawableOf(account));
  const blocked = wallet === null ? "Connect a wallet from the top bar to place a bet." : !offer.open ? offer.why : stale ? "The prices have stopped updating, so bets cannot be placed until they resume." : null;
  const problem = check !== null && !check.ok && text.trim() !== "" ? describeBetProblem(check.problem) : null;
  const ready = check?.ok === true && blocked === null && !busy && !pending && !gate.blocked;
  const describedBy = [blocked === null ? gate.describedBy : `${id}-blocked`, problem === null ? undefined : `${id}-problem`].filter((name) => name !== undefined).join(" ") || undefined;
  const submit = () => {
    if (!ready || check?.ok !== true || price === null || strike.yes === null) return;
    // The order quotes the yes price behind the price shown: the ask for Yes, the bid, one less the No ask, for No.
    const order = betOrder(side, "buy", strike.yes);
    const summary = describeBetRequest("buy", side, check.contracts, price, underlying, strike.strike, expiry.expiryMs);
    setPending(true);
    setAnnounce("");
    void placeBet(store, { market: strike.market, contracts: check.contracts, order, sellBack: false, summary }, "bet").then((filled) => {
      if (filled) setAnnounce(`Bought ${formatContracts(check.contracts)} ${named} contracts.`);
    }).finally(() => setPending(false));
  };
  return (
    <form aria-labelledby={`${id}-title`} onSubmit={(event) => { event.preventDefault(); submit(); }} className="mx-2 mt-2 rounded border border-line-2 bg-ink-2 p-3">
      <h4 id={`${id}-title`} className="text-label tracking-caps text-fg-2 uppercase">Buy {named}</h4>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-data sm:grid-cols-4">
        <div><dt className="text-label text-fg-3">Price per contract</dt><dd className="tabular-nums">{price === null ? "—" : formatBetPrice(price)}</dd></div>
        <div><dt className="text-label text-fg-3">Cost</dt><dd className="tabular-nums">{check?.ok === true ? formatUsd(check.cost) : "—"}</dd></div>
        <div><dt className="text-label text-fg-3">Pays if right</dt><dd className="tabular-nums">{check?.ok === true ? formatUsd(check.contracts) : "—"}</dd></div>
        <div><dt className="text-label text-fg-3">Available</dt><dd className="tabular-nums">{offer.open && offer.capacity !== null ? `${formatContracts(offer.capacity)} contracts` : "—"}</dd></div>
      </dl>
      <label htmlFor={`${id}-contracts`} className="mt-3 block text-caption text-fg-2">Contracts</label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <input {...AMOUNT_INPUT} ref={input} id={`${id}-contracts`} value={text} inputMode="numeric" maxLength={10} aria-invalid={problem !== null} aria-describedby={problem === null ? undefined : `${id}-problem`} onChange={(event) => { setText(event.target.value); setAnnounce(""); }} className={INPUT} />
        <button type="submit" aria-disabled={!ready} aria-describedby={describedBy} className={SUBMIT}>Buy {named}</button>
      </div>
      <p role="status" className="sr-only">{announce}</p>
      {check?.ok === true && <p className="mt-2 text-label leading-relaxed text-fg-3">The most you can lose on this bet is {formatUsd(check.cost)}, the price you pay.</p>}
      {blocked !== null && <p id={`${id}-blocked`} className="mt-2 text-label leading-relaxed text-fg-3">{blocked}</p>}
      {gate.note}
      <Notice surface="bet" />
      {problem !== null && <p id={`${id}-problem`} className="mt-2 text-label text-ember">{problem}</p>}
    </form>
  );
}
