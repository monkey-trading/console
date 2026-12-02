"use client";

/**
 * A market's financing over the last 30 days. The page shows it only once the trading server provides it, so a
 * server that does not shows nothing in its place; the panel holds its place until the first answer.
 */

import { useMemo } from "react";

import { formatCompactUsd } from "@/lib/chart-format";
import { beginsText, type SeriesData } from "@/lib/house-series";
import type { FeedState } from "@/lib/store/house-stats";
import { feedProblem } from "@/lib/store/house-feed-text";
import type { ConsoleState } from "@/lib/store/state";
import { formatStamp } from "@/lib/time";

import { Chart } from "../charts/Chart";
import { DataTable } from "../house/DataTable";
import { Panel, Quiet, Term } from "../house/Panel";
import { useSelected } from "../house/use-feed";

const DAYS = 30;
const DAY_MS = 86_400_000;
const TIP = "Financing is the daily charge for holding positions overnight, and it can also be a credit. A positive figure means traders paid the house on balance, and a negative figure means they received a credit.";

const selectNow = (s: ConsoleState) => s.now;

/** A day as `28 Oct`: a daily bucket starts at midnight, so its time of day says nothing. */
const day = (ms: number): string => formatStamp(ms).split(" ").slice(0, 2).join(" ");

/** The market's daily financing from `feed`, charted, with the latest day and the total over 30 days. */
export function FinancingPanel({ feed, className }: { feed: FeedState<SeriesData>; className?: string }) {
  const now = useSelected(selectNow);
  const data = feed.data;
  // A day with no charge has no entry, so the last 30 days are counted by date and not by entry.
  const points = useMemo(() => (data?.points ?? []).filter((p) => p.ts > now - DAYS * DAY_MS), [data, now]);
  if (data === null) {
    return (
      <Panel title="Financing" tip={TIP} className={className}>
        <Quiet>{feed.status === "loading" || feed.status === "waiting" ? "Loading financing…" : (feedProblem(feed, "financing") ?? "Financing is not yet available.")}</Quiet>
        <div className="min-h-44" aria-hidden="true" />
      </Panel>
    );
  }
  const latest = points.at(-1)?.value ?? null;
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const problem = feedProblem(feed, "financing");
  return (
    <Panel title="Financing" tip={TIP} className={className}>
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-data">
        <span><span className="text-fg-3"><Term label="Latest day" tip="The net financing on the most recent day on which financing was charged. It is positive when traders paid the house and negative when they received a credit." /> </span>{latest === null ? "—" : formatCompactUsd(latest)}</span>
        <span><span className="text-fg-3"><Term label={`Last ${DAYS} days`} tip="The net financing charged over the last 30 days, in US dollars." /> </span>{points.length === 0 ? "—" : formatCompactUsd(total)}</span>
      </p>
      {points.length === 0 ? (
        <p className="m-auto max-w-prose px-2 py-6 text-center text-caption text-fg-3">No financing has been charged in this market in the last {DAYS} days.</p>
      ) : (
        <div className="relative flex min-h-44 flex-1 flex-col">
          <Chart series={[{ id: "financing", label: "Financing", tone: "amber", kind: "bars", points }]} format={formatCompactUsd} label={`Daily financing in this market over the last ${DAYS} days`} />
          <DataTable summary="Financing as a table" caption={`Daily financing over the last ${points.length} days with a charge, newest first`} columns={["Day (UTC)", "Financing"]} rows={[...points].reverse().map((p) => ({ key: p.ts, head: day(p.ts), cells: [formatCompactUsd(p.value)] }))} />
        </div>
      )}
      <p className="text-label text-fg-3">{beginsText(data, formatStamp)}{problem === null ? "" : ` ${problem}`}</p>
    </Panel>
  );
}
