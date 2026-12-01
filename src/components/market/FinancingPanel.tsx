"use client";

/**
 * A market's financing over the last 30 days. It appears only once the trading server provides it, so a
 * server that does not shows nothing in its place.
 */

import { useMemo } from "react";

import { formatCompactUsd } from "@/lib/chart-format";
import type { MarketId } from "@/lib/engine/types";
import { beginsText } from "@/lib/house-series";
import { feedProblem } from "@/lib/store/house-feed-text";
import { financingFeed } from "@/lib/store/market-feeds";
import { formatStamp } from "@/lib/time";

import { useSession } from "../ConsoleProvider";
import { Chart } from "../charts/Chart";
import { DataTable } from "../house/DataTable";
import { Panel, Term } from "../house/Panel";
import { useFeed } from "../house/use-feed";

const DAYS = 30;
const TIP = "Financing is the daily charge for holding positions overnight, and it can also be a credit. A positive figure means traders paid the house on balance, and a negative figure means they received a credit.";

/** The market's daily financing, charted, with the latest day and the total over 30 days. */
export function FinancingPanel({ market, className }: { market: MarketId; className?: string }) {
  const { store } = useSession();
  const feed = useFeed(useMemo(() => financingFeed(store, market), [store, market]));
  const data = feed.data;
  const points = useMemo(() => (data?.points ?? []).slice(-DAYS), [data]);
  // A server that does not provide financing, or has not answered yet, has nothing to show.
  if (data === null) return feed.status === "failed" ? <Panel title="Financing" tip={TIP} className={className}><p className="text-label text-fg-3">{feedProblem(feed, "financing")}</p></Panel> : null;
  const latest = points.at(-1)?.value ?? null;
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const problem = feedProblem(feed, "financing");
  return (
    <Panel title="Financing" tip={TIP} className={className}>
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-data">
        <span><span className="text-fg-3"><Term label="Latest day" tip="The net financing for the most recent day with a charge. It is positive when traders paid the house and negative when they received a credit." /> </span>{latest === null ? "—" : formatCompactUsd(latest)}</span>
        <span><span className="text-fg-3"><Term label={`Last ${DAYS} days`} tip="The net financing over the last 30 days in the chart, in US dollars." /> </span>{points.length === 0 ? "—" : formatCompactUsd(total)}</span>
      </p>
      {points.length === 0 ? (
        <p className="m-auto max-w-prose px-2 py-6 text-center text-caption text-fg-3">No financing has been charged in this market yet.</p>
      ) : (
        <div className="relative flex min-h-44 flex-1 flex-col">
          <Chart series={[{ id: "financing", label: "Financing", tone: "amber", kind: "bars", points }]} format={formatCompactUsd} label={`Daily financing in this market over the last ${DAYS} days`} />
          <DataTable summary="Financing as a table" caption={`Daily financing over the last ${points.length} days, newest first`} columns={["Day (UTC)", "Financing"]} rows={[...points].reverse().map((p) => ({ key: p.ts, head: formatStamp(p.ts), cells: [formatCompactUsd(p.value)] }))} />
        </div>
      )}
      <p className="text-label text-fg-3">{beginsText(data, formatStamp)}{problem === null ? "" : ` ${problem}`}</p>
    </Panel>
  );
}
