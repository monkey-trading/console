"use client";

/** The middle pane: the selected market's price, the timeframe switch, and the chart. */

import { TIMEFRAMES } from "@/lib/bars";
import { displaySymbol } from "@/lib/knock-out";
import { fixedToNumber, moveBps } from "@/lib/fixed";
import { formatMovePercent } from "@/lib/format";
import { NO_LEVELS } from "@/lib/levels";
import { closeOutMarker } from "@/lib/liquidation";
import type { MarketModel } from "@/lib/models";
import { formatMark, splitDecimals } from "@/lib/price-format";
import type { ConsoleState } from "@/lib/store/state";
import { marketStatus, STATUS_LABELS } from "@/lib/unpriced";

import { useConsole, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";
import { PriceChart, type PriceMarker } from "./PriceChart";
import { usePrefs } from "./use-prefs";

/**
 * The lines drawn across the chart: the open position's entry, take profit, stop loss and close-out price, and resting orders.
 * Each line's colour follows its direction: a buy order or a long's entry is green, a sell order or a
 * short's entry is red. The take profit is a solid green line and the stop loss a solid red one, on either side. The close-out is grey
 * and dashed. With `lines` off (a Settings preference) the entry, the levels and the orders are not drawn; the close-out is a risk figure and stays.
 */
export function markersFor(state: ConsoleState, market: MarketModel, lines = true): PriceMarker[] {
  const out: PriceMarker[] = [];
  const position = state.account?.positions.find((p) => p.market === market.id);
  if (state.account && position) {
    if (lines) out.push({ price: fixedToNumber(position.entry), tone: position.qty > 0n ? "glow" : "ember", style: "dotted", title: `${position.qty > 0n ? "Long" : "Short"} entry` });
    const { takeProfit, stopLoss } = position.levels ?? NO_LEVELS;
    if (lines && takeProfit !== null) out.push({ price: fixedToNumber(takeProfit), tone: "glow", style: "solid", title: "Take profit" });
    if (lines && stopLoss !== null) out.push({ price: fixedToNumber(stopLoss), tone: "ember", style: "solid", title: position.levels?.guaranteed === true ? "Guaranteed stop loss" : "Stop loss" });
    if (lines && position.trailingStop !== undefined) out.push({ price: fixedToNumber(position.trailingStop), tone: "ember", style: "solid", title: "Trailing stop" });
    const liq = closeOutMarker(state.account, market);
    if (liq !== null) out.push({ price: fixedToNumber(liq), tone: "fg-3", style: "dashed", title: "Close-out" });
  }
  for (const order of lines ? (state.account?.orders ?? []) : []) {
    if (order.market === market.id && order.kind.kind !== "market") out.push({ price: Number(order.kind.price), tone: order.side === "buy" ? "glow" : "ember", style: "dotted", title: `${order.kind.kind === "limit" ? "Limit" : "Stop"} ${order.side}` });
  }
  return out;
}

/** The status label's colour, hidden on wide screens except for a market with no live price; Tailwind needs each class name whole. */
const STATUS_TEXT = { open: "text-glow lg:hidden", closed: "text-ember lg:hidden", unpriced: "text-amber", unfed: "text-fg-3" } as const;

/** The selected market's header and chart. */
export function ChartPanel() {
  const state = useConsole();
  const { store } = useSession();
  const { chartLines } = usePrefs().prefs;
  const market = state.markets.find((m) => m.id === state.selected);
  if (!market) return null;
  const bars = state.bars[market.id]?.[state.timeframe] ?? [];
  const change = market.mark !== null && market.reference !== null ? moveBps(market.reference, market.mark) : 0;
  const shown = market.mark === null ? "—" : formatMark(market.mark, market.places);
  const [whole, decimals] = splitDecimals(shown);
  // The status shows on narrow screens, where the market list is on another view; a market with no live price is marked at every width.
  const status = marketStatus(market);
  return (
    <div className="flex min-w-0 flex-1 flex-col lg:min-h-[26rem]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:px-6 lg:py-4">
        <div>
          <h2 id="market-title" tabIndex={-1} className="text-sm font-medium outline-none">{displaySymbol(market.symbol)} <span className="ml-2 text-caption font-normal text-fg-3">{market.name}</span> <span className={`ml-2 text-label font-normal ${STATUS_TEXT[status]}`}>{STATUS_LABELS[status]}</span></h2>
          <p className="mt-1 text-2xl tracking-tight lg:mt-2">
            <span aria-hidden="true">{whole}<span className="text-fg-3">{decimals}</span></span>{" "}
            <span aria-hidden="true" className={`text-caption ${change < 0 ? "text-ember" : "text-glow"}`}>{formatMovePercent(change)}</span>
            <span className="sr-only">{market.symbol} reference price {shown === "—" ? "unavailable" : shown}</span>
          </p>
        </div>
        <div role="group" aria-label="Timeframe" className="grid w-full grid-cols-5 gap-1 sm:w-auto lg:flex">
          {TIMEFRAMES.map((tf) => (
            <button key={tf.id} type="button" aria-pressed={state.timeframe === tf.id} onClick={() => store.setTimeframe(tf.id)}
              className={`min-h-11 rounded border px-2 py-1 text-label sm:min-w-14 lg:min-h-0 lg:min-w-0 focus-visible:outline-2 focus-visible:outline-glow ${state.timeframe === tf.id ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2 hover:text-fg"}`}>
              {tf.id}
            </button>
          ))}
        </div>
      </div>
      <div className="px-4 pb-2 sm:px-6"><Notice surface="chart" /></div>
      <PriceChart symbol={market.symbol} places={market.places} bars={bars} seriesKey={`${market.id}-${state.timeframe}`} markers={markersFor(state, market, chartLines)} />
    </div>
  );
}
