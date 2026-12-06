"use client";

/** The connected account's bets: each holding's question, side, contracts, what was paid, what selling it back pays now and what it pays if it wins, with Sell back. */

import { useId, useLayoutEffect, useRef, useState } from "react";

import { sellBackOrder, strikeOf, type BetBoard, type BetHolding } from "@/lib/bets";
import { sellBackBlock } from "@/lib/bet-ticket";
import { betQuestion, describeBetRequest, formatBetPrice, formatContracts, SELL_BACK_TIP } from "@/lib/bet-words";
import { formatUsd, SCALE } from "@/lib/fixed";
import { placeBet } from "@/lib/store/bet-actions";
import type { ConsoleState } from "@/lib/store/state";

import { useConsoleValue, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { Panel, Row } from "../house/Panel";
import { useSelected } from "../house/use-feed";

const SELL = "min-h-11 rounded border border-line-2 px-3 py-2 text-caption text-fg hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 aria-disabled:hover:border-line-2 lg:min-h-0";

const selectHolder = (s: ConsoleState) => ({ connected: s.wallet !== null, readOnly: s.wallet?.readOnly === true, read: s.accountRead, readFailed: s.notices.accountRead !== undefined, holdings: s.account?.binaries });

/** The holdings panel, reading each question's price and state from `board`. */
export function BetHoldings({ board }: { board: BetBoard }) {
  const { connected, readOnly, read, readFailed, holdings } = useSelected(selectHolder);
  const [selling, setSelling] = useState<number | null>(null);
  const gate = useSignGate(`${useId()}-gate`);
  return (
    <Panel title="Your bets" tip="Each contract pays 1 USDC if your answer is right and nothing if it is wrong. A bet settles on its own at expiry, and the result appears below.">
      <div data-focus-home="" tabIndex={-1} className="flex flex-col gap-2 focus-visible:outline-2 focus-visible:outline-glow">
        {!connected ? (
          <p className="text-data text-fg-2">Connect a wallet from the top bar to see your bets and to place them.</p>
        ) : !read ? (
          // Nothing is said of the holdings until the account read has landed, so an unread account is not taken for one with no bets.
          <p className="min-h-24 text-data text-fg-2">{readFailed ? null : "Loading your account…"}</p>
        ) : holdings === undefined ? (
          <p className="text-data text-fg-2">You do not hold any bets.</p>
        ) : (
          <ul className="flex flex-col">
            {holdings.map((holding) => (
              <HoldingRow key={holding.market} holding={holding} board={board} readOnly={readOnly} gate={gate} selling={selling} onSelling={setSelling} />
            ))}
          </ul>
        )}
        {gate.note}
        <Notice surface="accountRead" />
        <Notice surface="betHoldings" />
      </div>
    </Panel>
  );
}

/** One holding with its Sell back button; `selling` is the holding a sale back is under way for, which holds every button. */
function HoldingRow({ holding, board, readOnly, gate, selling, onSelling }: { holding: BetHolding; board: BetBoard; readOnly: boolean; gate: ReturnType<typeof useSignGate>; selling: number | null; onSelling: (market: number | null) => void }) {
  const id = useId();
  const { store } = useSession();
  const busy = useConsoleValue((s) => s.busy);
  const row = useRef<HTMLLIElement>(null);
  // Sold back while it holds focus, the row goes, and the panel takes the focus, so the user's place is not dropped to the top of the page.
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node !== null && node.contains(document.activeElement)) node.closest<HTMLElement>("[data-focus-home]")?.focus();
    };
  }, []);
  const named = holding.side === "yes" ? "Yes" : "No";
  const block = readOnly ? "Selling back is unavailable because you are viewing this account in read-only mode." : sellBackBlock(holding, strikeOf(board, holding.market));
  const order = sellBackOrder(holding);
  const ready = block === null && order !== null && !busy && selling === null && !gate.blocked;
  const sell = () => {
    if (!ready || holding.sellBack === null || order === null) return;
    const each = (holding.sellBack * SCALE) / holding.contracts;
    const summary = describeBetRequest("sell", holding.side, holding.contracts, each, holding.underlying, holding.strike, holding.expiryMs);
    onSelling(holding.market);
    void placeBet(store, { market: holding.market, contracts: holding.contracts, order, sellBack: true, summary }, "betHoldings").finally(() => onSelling(null));
  };
  return (
    <li ref={row} className="border-b border-line py-2 last:border-b-0">
      <p id={`${id}-question`} className="text-data text-fg">{betQuestion(holding.underlying, holding.strike, holding.expiryMs)}</p>
      <dl className="mt-1 space-y-1">
        <Row label="Answer" tip="The answer your contracts pay out on." value={`${named}, ${formatContracts(holding.contracts)} contracts`} tone="glow" />
        <Row label="Price paid" tip="The average price you paid for each contract." value={formatBetPrice(holding.paidPerContract)} />
        <Row label="Selling back pays" tip={SELL_BACK_TIP} value={holding.sellBack === null ? "—" : formatUsd(holding.sellBack)} />
        <Row label="Pays if right" tip="What the holding pays at expiry if your answer is right: 1 USDC for each contract." value={formatUsd(holding.payoutIfWins)} />
      </dl>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={sell} aria-disabled={!ready} aria-describedby={[`${id}-question`, block === null ? gate.describedBy : `${id}-block`].filter((name) => name !== undefined).join(" ")} className={SELL}>
          {selling === holding.market ? "Selling back…" : "Sell back"}
        </button>
        {block !== null && <p id={`${id}-block`} className="text-label leading-relaxed text-fg-3">{block}</p>}
      </div>
    </li>
  );
}
