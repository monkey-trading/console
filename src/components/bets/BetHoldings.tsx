"use client";

/** The connected account's bets: each holding's question, side, contracts, what was paid, what selling it back pays now and what it pays if it wins, with Sell back. */

import { useId, useLayoutEffect, useRef, useState } from "react";

import { sellBackOrder, strikeOf, type BetBoard, type BetHolding } from "@/lib/bets";
import { sellBackBlock, type PendingFill } from "@/lib/bet-ticket";
import { betQuestion, contractsOf, describeBetRequest, formatBetAmount, formatBetPrice, SELL_BACK_TIP } from "@/lib/bet-words";
import { SCALE } from "@/lib/fixed";
import { placeBet } from "@/lib/store/bet-actions";
import type { ConsoleState } from "@/lib/store/state";

import { useConsoleValue, useSession } from "../ConsoleProvider";
import { Notice } from "../Notice";
import { useSignGate } from "../SignGate";
import { Panel, Row } from "../house/Panel";
import { useSelected } from "../house/use-feed";

const SELL = "min-h-11 rounded border border-line-2 px-3 py-2 text-caption text-fg hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 aria-disabled:hover:border-line-2 lg:min-h-0";

const selectHolder = (s: ConsoleState) => ({ connected: s.wallet !== null, readOnly: s.wallet?.readOnly === true, read: s.accountRead, readFailed: s.notices.accountRead !== undefined, holdings: s.account?.binaries });

/** What a row needs beyond its holding: the board, whether the account is read-only, the signing gate, and the sale under way and the last one asked for. */
interface RowProps {
  holding: BetHolding;
  board: BetBoard;
  readOnly: boolean;
  gate: ReturnType<typeof useSignGate>;
  /** The market whose sale back is under way, which holds every button. */
  selling: number | null;
  /** The market of the last sale back asked for, under whose row its refusal shows. */
  lastSold: number | null;
  /** Whether a fill on the holding's question is not yet in the account read, so the row's figures may be out of date. */
  unread: boolean;
  onSell: (market: number) => void;
  /** A sale back answered: the fill it made, if it filled, and what a screen reader is told. */
  onSold: (fill: PendingFill | null, announce: string) => void;
}

/** The holdings panel, reading each question's price and state from `board`, and the page's fills not yet read (`standingFills`), which it adds to. */
export function BetHoldings({ board, fills, onFill }: { board: BetBoard; fills: readonly PendingFill[]; onFill: (fill: PendingFill) => void }) {
  const { connected, readOnly, read, readFailed, holdings } = useSelected(selectHolder);
  const [selling, setSelling] = useState<number | null>(null);
  // A holding a fill not yet read has sold back is not listed, since the read still shows what the fill sold.
  const shown = (holdings ?? []).filter((holding) => !fills.some((fill) => fill.market === holding.market && fill.held === 0n));
  const [lastSold, setLastSold] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const gate = useSignGate(`${useId()}-gate`);
  return (
    <Panel title="Your bets" tip="Each contract pays 1 USDC if your answer is right and nothing if it is wrong. A bet settles on its own at expiry, and the result appears below.">
      <div data-focus-home="" tabIndex={-1} className="flex flex-col gap-2 focus-visible:outline-2 focus-visible:outline-glow">
        {!connected ? (
          <p className="text-data text-fg-2">Connect a wallet from the top bar to see your bets and to place them.</p>
        ) : !read ? (
          // Nothing is said of the holdings until the account read has landed, so an unread account is not taken for one with no bets.
          <p className="min-h-24 text-data text-fg-2">{readFailed ? null : "Loading your account…"}</p>
        ) : shown.length === 0 ? (
          <p className="text-data text-fg-2">You do not hold any bets.</p>
        ) : (
          <ul className="flex flex-col">
            {shown.map((holding) => (
              <HoldingRow
                key={holding.market} holding={holding} board={board} readOnly={readOnly} gate={gate} selling={selling} lastSold={lastSold}
                unread={fills.some((fill) => fill.market === holding.market)}
                onSell={(market) => { setSelling(market); setLastSold(market); setAnnounce(""); }}
                onSold={(fill, said) => { setSelling(null); setAnnounce(said); if (fill !== null) onFill(fill); }}
              />
            ))}
          </ul>
        )}
        {/* A sale back's result shows as its row leaving, so a screen reader is told it here, in a region that outlives the row. */}
        <p role="status" className="sr-only">{announce}</p>
        {gate.note}
        <Notice surface="accountRead" />
      </div>
    </Panel>
  );
}

/** One holding with its Sell back button, and the refusal of a sale back asked for from it. */
function HoldingRow({ holding, board, readOnly, gate, selling, lastSold, unread, onSell, onSold }: RowProps) {
  const id = useId();
  const { store } = useSession();
  const busy = useConsoleValue((s) => s.busy);
  // A sale back is bounded by its underlying's slippage limit, which the strike keeps from its listing.
  const boundBps = useConsoleValue((s) => s.markets.find((m) => m.symbol === holding.underlying)?.view.max_slippage_bps ?? null);
  const row = useRef<HTMLLIElement>(null);
  // Sold back while it holds focus, the row goes, and the panel takes the focus, so the user's place is not dropped to the top of the page.
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node !== null && node.contains(document.activeElement)) node.closest<HTMLElement>("[data-focus-home]")?.focus();
    };
  }, []);
  const block = readOnly ? "Selling back is unavailable because you are viewing this account in read-only mode." : unread ? "Your latest order on this question is not yet shown in your account, so this bet can be sold back once it is." : boundBps === null ? "The terms of this market are not yet available." : sellBackBlock(holding, strikeOf(board, holding.market));
  const order = boundBps === null ? null : sellBackOrder(holding, boundBps);
  const ready = block === null && order !== null && !busy && selling === null && !gate.blocked;
  const sell = () => {
    if (!ready || holding.sellBack === null || order === null) return;
    const each = (holding.sellBack * SCALE) / holding.contracts;
    const contracts = contractsOf(holding.contracts, holding.side);
    const summary = describeBetRequest("sell", holding.side, holding.contracts, each, holding.underlying, holding.strike, holding.expiryMs);
    onSell(holding.market);
    void placeBet(store, { market: holding.market, contracts: holding.contracts, order, sellBack: true, summary }, "betHoldings").then(
      (fill) => onSold(fill, fill === null ? "" : `Sold back ${contracts}.`),
      () => onSold(null, ""),
    );
  };
  return (
    <li ref={row} className="border-b border-line py-2 last:border-b-0">
      <p id={`${id}-question`} className="text-data text-fg">{betQuestion(holding.underlying, holding.strike, holding.expiryMs)}</p>
      <dl className="mt-1 space-y-1">
        <Row label="Holding" tip="This is the answer your contracts pay out on, and the number of contracts you hold." value={contractsOf(holding.contracts, holding.side)} tone="glow" />
        <Row label="Price paid" tip="This is the average price you paid for each contract." value={formatBetPrice(holding.paidPerContract, true)} />
        <Row label="Selling back pays" tip={SELL_BACK_TIP} value={holding.sellBack === null ? "—" : formatBetAmount(holding.sellBack)} />
        <Row label="Pays if right" tip="This is what the holding pays at expiry if your answer is right, which is 1 USDC for each contract." value={formatBetAmount(holding.payoutIfWins)} />
      </dl>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={sell} aria-disabled={!ready} aria-describedby={[`${id}-question`, block === null ? gate.describedBy : `${id}-block`].filter((name) => name !== undefined).join(" ")} className={SELL}>
          {selling === holding.market ? "Selling back…" : "Sell back"}
        </button>
        {block !== null && <p id={`${id}-block`} className="text-label leading-relaxed text-fg-3">{block}</p>}
      </div>
      {/* The refusal of a sale back shows at the holding it was asked for from; its regions exist from the press, so it is announced. */}
      {lastSold === holding.market && <Notice surface="betHoldings" />}
    </li>
  );
}
