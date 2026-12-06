"use client";

/** The questions: a choice of underlying, then of its expiry, then that expiry's questions, each with a Yes and a No price, and the ticket under the one chosen. */

import { useState } from "react";

import type { BetBoard, BetSide } from "@/lib/bets";
import { knownQty, type PendingFill } from "@/lib/bet-ticket";
import { betQuestion, cutoffText, expiryName, lastOrderOn, SETTLE_NOTE } from "@/lib/bet-words";
import { formatSpan } from "@/lib/time";

import { useConsoleValue } from "../ConsoleProvider";
import { NoticeView } from "../Notice";
import { Panel, PANEL_TITLE } from "../house/Panel";
import { NodeTime } from "../NodeTime";
import { BetRow } from "./BetRow";

/** What the panel's questions are, beside its title. */
const QUESTIONS_TIP = "Each question asks whether the index will settle at or above a price at a set time. Each button shows the price of one contract, which pays 1 USDC if your answer is right.";

const CHOICE = "min-h-11 rounded border px-3 py-2 text-left text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow";
const chosen = (on: boolean) => (on ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2 hover:border-edge");

/** What the panel shows the questions of, and the fills no read on screen shows yet. */
interface BetQuestionsProps {
  board: BetBoard;
  /** While the prices have stopped updating, which holds every Buy. */
  stale: boolean;
  /** The fills that stand for the account the terminal acts for (`standingFills`). */
  fills: readonly PendingFill[];
}

/** The questions of `board`. */
export function BetQuestions({ board, stale, fills }: BetQuestionsProps) {
  const [underlyingId, setUnderlyingId] = useState<number | null>(null);
  const [expiryKey, setExpiryKey] = useState<string | null>(null);
  const [chosenBet, setChosenBet] = useState<{ market: number; side: BetSide } | null>(null);
  // The question of the last Buy, under which its refusal and the wallet's request show, and whether it is under way, which holds every Buy.
  const [lastSent, setLastSent] = useState<{ market: number; question: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [announce, setAnnounce] = useState("");
  const holdings = useConsoleValue((s) => s.account?.binaries);
  const notice = useConsoleValue((s) => s.notices.bet);
  const prompt = useConsoleValue((s) => (s.promptAt === "bet" ? s.prompt : null));
  const underlying = board.underlyings.find((u) => u.market === underlyingId) ?? board.underlyings[0];
  // A bet is bounded by its underlying's slippage limit, which each of its strikes keeps from its listing.
  const boundBps = useConsoleValue((s) => s.markets.find((m) => m.id === underlying?.market)?.view.max_slippage_bps ?? null);
  const keyOf = (e: { kind: string; expiryMs: number }) => `${e.kind}:${e.expiryMs}`;
  // The expiry chosen, or the first that still takes bets, or the soonest while none does.
  const expiry = underlying?.expiries.find((e) => keyOf(e) === expiryKey) ?? underlying?.expiries.find((e) => e.cutoffMs > board.nowMs) ?? underlying?.expiries[0];
  // The question of the last Buy is off screen once another underlying or expiry is chosen.
  const away = lastSent !== null && expiry?.strikes.some((strike) => strike.market === lastSent.market) !== true;
  return (
    <Panel title="Questions" tip={QUESTIONS_TIP}>
      <fieldset className="flex flex-wrap gap-2">
        <legend className={`${PANEL_TITLE} mb-2`}>Market</legend>
        {board.underlyings.map((u) => (
          <button key={u.market} type="button" aria-pressed={u.market === underlying?.market} onClick={() => { setUnderlyingId(u.market); setExpiryKey(null); setChosenBet(null); }} className={`${CHOICE} ${chosen(u.market === underlying?.market)}`}>{u.symbol}</button>
        ))}
      </fieldset>
      {underlying === undefined || underlying.expiries.length === 0 ? (
        <p className="text-data text-fg-2">No questions are listed at the moment. New questions are listed for each expiry once prices are available.</p>
      ) : (
        <>
          <fieldset className="mt-2 grid gap-2 sm:grid-cols-2">
            <legend className={`${PANEL_TITLE} mb-2`}>Expiry</legend>
            {underlying.expiries.map((e) => (
              <button key={keyOf(e)} type="button" aria-pressed={expiry !== undefined && keyOf(e) === keyOf(expiry)} onClick={() => { setExpiryKey(keyOf(e)); setChosenBet(null); }} className={`${CHOICE} ${chosen(expiry !== undefined && keyOf(e) === keyOf(expiry))}`}>
                <span className="block">{expiryName(e.kind, e.expiryMs)}</span>
                <span className="block text-label text-fg-3"><NodeTime format={(at) => (at >= e.cutoffMs ? "Closed until settlement" : `${formatSpan(e.expiryMs - at)} left`)} /></span>
              </button>
            ))}
          </fieldset>
          {expiry !== undefined && (
            <div className="mt-2">
              <p className="text-label leading-relaxed text-fg-2">{SETTLE_NOTE}</p>
              <p className="mt-1 text-label leading-relaxed text-fg-3">
                <NodeTime format={(at) => cutoffText(expiry.expiryMs, expiry.cutoffMs, at)} />
              </p>
              <div className="mt-2 hidden grid-cols-[minmax(0,1fr)_6.5rem_6.5rem] gap-2 px-2 text-label text-fg-3 sm:grid" aria-hidden="true">
                <span>Question</span>
                <span className="text-center">Yes</span>
                <span className="text-center">No</span>
              </div>
              <ul className="mt-1 flex flex-col">
                {expiry.strikes.map((strike) => (
                  <BetRow
                    key={strike.market} strike={strike} underlying={underlying.symbol} expiry={expiry} stale={stale} boundBps={boundBps}
                    held={knownQty(strike.market, holdings, fills)} sent={lastSent?.market === strike.market} sending={sending}
                    chosen={chosenBet?.market === strike.market ? chosenBet.side : null}
                    onChoose={(side) => setChosenBet(side === null ? null : { market: strike.market, side })}
                    onSend={() => { setLastSent({ market: strike.market, question: betQuestion(underlying.symbol, strike.strike, expiry.expiryMs) }); setSending(true); setAnnounce(""); }}
                    onAnswered={(said) => { setSending(false); setAnnounce(said); }}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {/* A Buy's result is told here, in a region that outlives its ticket; its refusal shows under its question, or here, naming it, once that is not on screen. */}
      <p role="status" className="sr-only">{announce}</p>
      <NoticeView notice={away && notice !== undefined ? { ...notice, text: notice.tone === "error" ? `${lastOrderOn(lastSent.question)} ${notice.text}` : notice.text } : undefined} prompt={away ? prompt : null} />
    </Panel>
  );
}
