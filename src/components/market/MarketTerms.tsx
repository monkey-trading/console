"use client";

/** The terms a market trades on: its hours, the spread and the margin by position size, and the smallest order. */

import { useCallback } from "react";

import type { MarketId } from "@/lib/engine/types";
import { formatUsd, fixedFromWire } from "@/lib/fixed";
import { describeSchedule } from "@/lib/schedule";
import { bandRows, marginRate, spreadRate } from "@/lib/spread-bands";
import type { ConsoleState } from "@/lib/store/state";

import { Panel, Quiet, Row, Term } from "../house/Panel";
import { useSelected } from "../house/use-feed";

const SPREAD_TIP = "The spread is the difference between the price you pay and the market price, charged on each fill. A larger position pays a wider spread on the portion of it that falls within each size band.";
const MARGIN_TIP = "Margin is the amount of your own money you must hold against a position. A larger position requires a higher share of its value as margin.";
const BASE_NOTE = "These are the standard rates for this market. The spread you pay and the margin you must hold can be higher, depending on your account's trading volume and on market conditions.";
const WEEKEND_NOTE = "These are the standard rates for this market. The spread you pay and the margin you must hold can be higher, depending on your account's trading volume and on market conditions, and the margin is higher while the weekend closure approaches.";

function Bands({ label, tip, rows }: { label: string; tip: string; rows: readonly { span: string; rate: string }[] }) {
  return (
    <div>
      <h4 className="text-caption text-fg-3"><Term label={label} tip={tip} /></h4>
      <table className="mt-1 w-full border-collapse">
        <caption className="sr-only">{label} by position size</caption>
        <tbody>
          {rows.map((row) => (
            <tr key={row.span} className="border-t border-line text-data">
              <th scope="row" className="py-1 text-left font-normal text-fg-2">{row.span}</th>
              <td className="py-1 text-right tabular-nums text-fg">{row.rate}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A market's trading hours, spread and margin by position size, and its smallest order. */
export function MarketTerms({ market, className }: { market: MarketId; className?: string }) {
  const select = useCallback((s: ConsoleState) => {
    const view = s.markets.find((m) => m.id === market)?.view;
    return view === undefined ? null : { schedule: view.schedule, spread: view.spread_tiers, margin: view.margin_tiers, minimum: view.min_order_notional, weekend: view.weekend_margin !== undefined };
  }, [market]);
  const terms = useSelected(select);
  return (
    <Panel title="Standard trading terms" tip="These are the standard costs of trading this market and the standard margin it requires. Both depend on the size of the position." className={className}>
      {terms === null ? (
        <Quiet>The terms of this market are not yet available.</Quiet>
      ) : (
        <>
          <dl className="space-y-1">
            <Row label="Trading hours" tip="These are the times at which the market accepts new orders. They are given in the time zone shown." value={describeSchedule(terms.schedule)} />
            <Row label="Smallest order" tip="This is the smallest value of an order that opens or increases a position, in US dollars." value={formatUsd(fixedFromWire(terms.minimum))} />
          </dl>
          <Bands label="Spread" tip={SPREAD_TIP} rows={bandRows(terms.spread, spreadRate)} />
          <Bands label="Margin" tip={MARGIN_TIP} rows={bandRows(terms.margin, marginRate)} />
          <p className="text-label text-fg-3">{terms.weekend ? WEEKEND_NOTE : BASE_NOTE}</p>
        </>
      )}
    </Panel>
  );
}
