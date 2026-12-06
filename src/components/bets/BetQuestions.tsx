"use client";

/** The questions: a choice of underlying, then of its expiry, then that expiry's questions, each with a Yes and a No price, and the ticket under the one chosen. */

import { useState } from "react";

import type { BetBoard, BetSide } from "@/lib/bets";
import { knownQty, standingFills, withFill, type PendingFill } from "@/lib/bet-ticket";
import type { ConsoleState } from "@/lib/store/state";
import { actingAddress } from "@/lib/sub-accounts";
import { expiryName, SETTLE_NOTE } from "@/lib/bet-words";
import { formatSpan, formatSpanWords } from "@/lib/time";

import { useConsoleValue } from "../ConsoleProvider";
import { Panel, PANEL_TITLE } from "../house/Panel";
import { useSelected } from "../house/use-feed";
import { NodeTime } from "../NodeTime";
import { BetRow } from "./BetRow";

/** What the panel's questions are, beside its title. */
const QUESTIONS_TIP = "Each question asks whether the index will settle at or above a price at a set time. Each button shows the price of one contract, which pays 1 USDC if your answer is right.";

const selectAccount = (s: ConsoleState): string | null => actingAddress(s);

const CHOICE = "min-h-11 rounded border px-3 py-2 text-left text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow";
const chosen = (on: boolean) => (on ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2 hover:border-edge");

/** The questions of `board`; `stale` while its prices have stopped updating, which holds every Buy. */
export function BetQuestions({ board, stale }: { board: BetBoard; stale: boolean }) {
  const [underlyingId, setUnderlyingId] = useState<number | null>(null);
  const [expiryKey, setExpiryKey] = useState<string | null>(null);
  const [chosenBet, setChosenBet] = useState<{ market: number; side: BetSide } | null>(null);
  // Each question's last fill, until the account read moves past it: until then the read may not hold it, and a buy of the other side could sell it back.
  const [pending, setPending] = useState<readonly PendingFill[]>([]);
  const holdings = useConsoleValue((s) => s.account?.binaries);
  const account = useSelected(selectAccount);
  const standing = standingFills(pending, account, holdings);
  if (standing.length !== pending.length) setPending(standing);
  const underlying = board.underlyings.find((u) => u.market === underlyingId) ?? board.underlyings[0];
  // A bet is bounded by its underlying's slippage limit, which each of its strikes keeps from its listing.
  const boundBps = useConsoleValue((s) => s.markets.find((m) => m.id === underlying?.market)?.view.max_slippage_bps ?? null);
  const keyOf = (e: { kind: string; expiryMs: number }) => `${e.kind}:${e.expiryMs}`;
  // The expiry chosen, or the first that still takes bets, or the soonest while none does.
  const expiry = underlying?.expiries.find((e) => keyOf(e) === expiryKey) ?? underlying?.expiries.find((e) => e.cutoffMs > board.nowMs) ?? underlying?.expiries[0];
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
                <NodeTime format={(at) => (at >= expiry.cutoffMs ? "Bets on this expiry have closed and will settle at expiry." : `Bets close in ${formatSpanWords(expiry.cutoffMs - at)}, 45 minutes before expiry.`)} />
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
                    held={knownQty(strike.market, holdings, standing)}
                    chosen={chosenBet?.market === strike.market ? chosenBet.side : null}
                    onChoose={(side) => setChosenBet(side === null ? null : { market: strike.market, side })}
                    onFilled={(held, before) => { if (account !== null) setPending((fills) => withFill(fills, { account: account.toLowerCase(), market: strike.market, before, held })); }}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
