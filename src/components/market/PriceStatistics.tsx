"use client";

/** A market's volatility and its correlation with the other listed markets, worked from daily closing prices, with the method stated. */

import { useMemo } from "react";

import type { AssetClass, MarketId } from "@/lib/engine/types";
import { maxReturnGapDays, MIN_COMMON_DAYS, MIN_RETURNS, periodsPerYear, STATS_WINDOW_DAYS, volatility } from "@/lib/market-stats";
import { feedProblem } from "@/lib/store/house-feed-text";
import type { FeedStatus } from "@/lib/store/house-stats";
import { closesFeed, correlationsFeed, type CorrelationRow } from "@/lib/store/market-feeds";

import { useSession } from "../ConsoleProvider";
import { Panel, Quiet, Row } from "../house/Panel";
import { useFeed, useSelected } from "../house/use-feed";
import { useMarketOptions } from "../house/use-markets";
import { selectEnclave } from "./use-enclave";

const METHOD = `Volatility is the sample standard deviation of daily logarithmic price changes over the last ${STATS_WINDOW_DAYS} days, shown as a yearly percentage using 365 days for crypto markets and 252 trading days for all others. For crypto markets, a change across a missing day is left out, and for all others, a change across more than four days is left out. Correlation compares the price changes between the days on which both markets have a closing price. Closing prices are taken at midnight UTC, and today is left out.`;
const SCALE = "A correlation of +1 means two markets have moved together, 0 means their daily changes show no consistent relationship, and −1 means they have moved in opposite directions.";

/** A correlation as a signed figure, or the reason there is none. */
export function describeCorrelation(row: CorrelationRow): string {
  const result = row.result;
  if (result === null) return row.failed ? "History could not be loaded" : "Unavailable";
  if (result.kind === "few") return `Fewer than ${MIN_COMMON_DAYS} shared days`;
  if (result.kind === "flat") return "Too little price variation";
  return `${result.value < 0 ? "−" : "+"}${Math.abs(result.value).toFixed(2)}`;
}

/** Values first, strongest relationship first, then the rest by name. */
export function orderCorrelations(rows: readonly CorrelationRow[]): CorrelationRow[] {
  const strength = (row: CorrelationRow): number => (row.result?.kind === "value" ? Math.abs(row.result.value) : -1);
  return [...rows].sort((a, b) => strength(b) - strength(a) || a.symbol.localeCompare(b.symbol));
}

/** The line and reserved height shown in the table's place while it has no rows, so the panels below it do not move when it arrives. */
export function tablePlaceholder(status: FeedStatus, others: number): { text: string; minHeight: string } | null {
  const minHeight = `${Math.min(18, (others + 1) * 1.75)}rem`;
  if (status === "loading") return { text: "Loading correlations…", minHeight };
  if (status === "waiting") return { text: "The trading server is preparing price history. The correlations will load automatically once it is ready.", minHeight };
  return null;
}

/** The market's volatility and the table of its correlations. */
export function PriceStatistics({ market, assetClass, className }: { market: MarketId; assetClass: AssetClass; className?: string }) {
  const { store } = useSession();
  const options = useMarketOptions();
  const others = useMemo(() => options.map((o) => ({ id: o.id, symbol: o.label })), [options]);
  const enclave = useSelected(selectEnclave);
  const closes = useFeed(useMemo(() => closesFeed(store, market, enclave), [store, market, enclave]));
  const correlations = useFeed(useMemo(() => (others.length === 0 ? null : correlationsFeed(store, market, others, enclave)), [store, market, others, enclave]));
  const vol = closes.data === null ? null : volatility(closes.data, periodsPerYear(assetClass), maxReturnGapDays(assetClass));
  const rows = useMemo(() => orderCorrelations(correlations.data ?? []), [correlations.data]);
  const placeholder = tablePlaceholder(correlations.status, others.length);
  const unavailable = closes.status === "unavailable" && closes.data === null;
  const problems = [feedProblem(closes, "the price history"), feedProblem(correlations, "the correlations")].filter((line) => line !== null);
  if (rows.some((row) => row.failed)) problems.push("The history of some markets could not be loaded, so their correlations may be missing or out of date. The app will try again at the next update.");
  return (
    <Panel title="Volatility and correlation" tip="These figures show how much this market's price moves from day to day and how closely it moves with other markets. Both are worked out from daily closing prices." className={className}>
      {unavailable ? (
        <Quiet>Price history is not yet available from this trading server.</Quiet>
      ) : (
        <>
          <dl className="space-y-1">
            <Row label={`Volatility, ${STATS_WINDOW_DAYS} days`} tip="Volatility measures the typical size of this market's daily price changes, shown as a yearly percentage. A higher figure means larger price swings." value={closes.data === null ? "…" : vol === null ? "Not yet available" : `${(vol * 100).toFixed(1)}%`} />
          </dl>
          {closes.data !== null && vol === null && <p className="text-label text-fg-3">There are fewer than {MIN_RETURNS} days of price changes for this market, so its volatility cannot yet be shown.</p>}
          {rows.length > 0 ? (
            <div role="region" aria-label="Correlation with other markets" tabIndex={0} className="max-h-72 max-w-full overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
              <table className="w-full border-collapse">
                <caption className="sr-only">This market&apos;s correlation with each other market over the last {STATS_WINDOW_DAYS} days, strongest first</caption>
                <thead>
                  <tr>
                    <th scope="col" className="py-1 text-left text-label font-normal tracking-caps text-fg-3 uppercase">Market</th>
                    <th scope="col" className="py-1 text-right text-label font-normal tracking-caps text-fg-3 uppercase">Correlation</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.market} className="border-t border-line text-caption">
                      <th scope="row" className="py-1 text-left font-normal text-fg-2">{row.symbol}</th>
                      <td className="py-1 text-right tabular-nums text-fg">{describeCorrelation(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            placeholder !== null && <div className="flex" style={{ minHeight: placeholder.minHeight }}><p className="m-auto text-center text-label text-fg-3">{placeholder.text}</p></div>
          )}
          <p className="text-label text-fg-3">{METHOD} {SCALE}</p>
          {problems.map((line) => <p key={line} className="text-label text-fg-3">{line}</p>)}
        </>
      )}
    </Panel>
  );
}
