"use client";

/** The ticket under a question: whole contracts of the side chosen, what they cost and pay, and Buy, at the price shown. */

import { useEffect, useId, useRef, useState } from "react";

import { withdrawableOf } from "@/lib/account-figures";
import { betOrder, checkBet, heldQty, type BetExpiry, type BetSide, type BetStrike } from "@/lib/bets";
import type { SideOffer } from "@/lib/bet-ticket";
import { describeBetFill, describeBetProblem, describeBetRequest, describeMaxLoss, formatBetAmount, formatBetPrice, formatContracts } from "@/lib/bet-words";
import type { Fixed } from "@/lib/fixed";
import { placeBet } from "@/lib/store/bet-actions";

import { useConsole, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { AMOUNT_INPUT } from "../amount-input";

const INPUT = "min-h-11 w-full min-w-0 rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const SUBMIT = "min-h-11 shrink-0 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";

/** What the ticket is for: the question and the side chosen, the side's offer now, whether the prices have stopped updating, and the bound its order carries. */
interface BetTicketProps {
  strike: BetStrike;
  side: BetSide;
  offer: SideOffer;
  underlying: string;
  expiry: BetExpiry;
  stale: boolean;
  /** The underlying's slippage limit, in bps of the 1 USD a contract pays; null until the markets are read. */
  boundBps: number | null;
  /** A fill, with what the account holds after it and what the account read held when it was sent. */
  onFilled: (held: Fixed, before: Fixed) => void;
}

/** A question's ticket. */
export function BetTicket({ strike, side, offer, underlying, expiry, stale, boundBps, onFilled }: BetTicketProps) {
  const id = useId();
  const { store } = useSession();
  const { account, accountRead, wallet, busy } = useConsole();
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
  const check = price === null || boundBps === null ? null : checkBet(text, price, offer.open ? offer.capacity : null, account === null ? null : withdrawableOf(account), boundBps);
  const blocked = wallet === null ? "Connect a wallet from the top bar to place a bet." : !accountRead ? "Your account is still loading, so bets cannot be placed until it has been read." : !offer.open ? offer.why : stale ? "The prices have stopped updating, so bets cannot be placed until they resume." : boundBps === null ? "The terms of this market are not yet available, so bets cannot be placed until they are." : null;
  const problem = check !== null && !check.ok && text.trim() !== "" ? describeBetProblem(check.problem) : null;
  const ready = check?.ok === true && blocked === null && !busy && !pending && !gate.blocked;
  const describedBy = [blocked === null ? gate.describedBy : `${id}-blocked`, problem === null ? undefined : `${id}-problem`].filter((name) => name !== undefined).join(" ") || undefined;
  const submit = () => {
    if (!ready || check?.ok !== true || price === null || strike.yes === null || boundBps === null) return;
    // The order quotes the yes price behind the price shown, the ask for Yes and the bid, one less the No ask, for No, and carries its bound.
    const order = betOrder(side, strike.yes, boundBps);
    const before = heldQty(account?.binaries, strike.market);
    const summary = describeBetRequest("buy", side, check.contracts, price, underlying, strike.strike, expiry.expiryMs);
    setPending(true);
    setAnnounce("");
    void placeBet(store, { market: strike.market, contracts: check.contracts, order, sellBack: false, summary }, "bet").then((held) => {
      if (held === null) return;
      onFilled(held, before);
      setAnnounce(describeBetFill(side, check.contracts, before, held));
    }).finally(() => setPending(false));
  };
  return (
    <form aria-labelledby={`${id}-title`} onSubmit={(event) => { event.preventDefault(); submit(); }} className="mx-2 mt-2 rounded border border-line-2 bg-ink-2 p-3">
      <h4 id={`${id}-title`} className="text-label tracking-caps text-fg-2 uppercase">Buy {named}</h4>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-data sm:grid-cols-3">
        <div><dt className="text-label text-fg-3">Price per contract</dt><dd className="tabular-nums">{price === null ? "—" : formatBetPrice(price)}</dd></div>
        <div><dt className="text-label text-fg-3">Cost at this price</dt><dd className="tabular-nums">{check?.ok === true ? formatBetAmount(check.cost) : "—"}</dd></div>
        <div><dt className="text-label text-fg-3">Most you can lose</dt><dd className="tabular-nums">{check?.ok === true ? formatBetAmount(check.maxCost, true) : "—"}</dd></div>
        <div><dt className="text-label text-fg-3">Pays if right</dt><dd className="tabular-nums">{check?.ok === true ? formatBetAmount(check.contracts) : "—"}</dd></div>
        <div><dt className="text-label text-fg-3">Contracts available</dt><dd className="tabular-nums">{offer.open && offer.capacity !== null ? formatContracts(offer.capacity) : "—"}</dd></div>
      </dl>
      <label htmlFor={`${id}-contracts`} className="mt-3 block text-caption text-fg-2">Contracts</label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <input {...AMOUNT_INPUT} ref={input} id={`${id}-contracts`} value={text} inputMode="numeric" maxLength={10} aria-invalid={problem !== null} aria-describedby={problem === null ? undefined : `${id}-problem`} onChange={(event) => { setText(event.target.value); setAnnounce(""); }} className={INPUT} />
        <button type="submit" aria-disabled={!ready} aria-describedby={describedBy} className={SUBMIT}>Buy {named}</button>
      </div>
      <p role="status" className="sr-only">{announce}</p>
      {check?.ok === true && boundBps !== null && <p className="mt-2 text-label leading-relaxed text-fg-3">{describeMaxLoss(boundBps, check.maxCost)}</p>}
      {blocked !== null && <p id={`${id}-blocked`} className="mt-2 text-label leading-relaxed text-fg-3">{blocked}</p>}
      {gate.note}
      <Notice surface="bet" />
      {problem !== null && <p id={`${id}-problem`} className="mt-2 text-label text-ember">{problem}</p>}
    </form>
  );
}
