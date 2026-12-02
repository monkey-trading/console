"use client";

/** The series charts: NAV with the liquidity floor, long and short exposure, and the withdrawal queue, which the House page and the Dashboard draw, and one market's trading volume, which its page draws. */

import { useMemo } from "react";

import type { MarketId } from "@/lib/engine/types";
import { fixedFromWire, fixedToNumber } from "@/lib/fixed";
import { exactTotals } from "@/lib/house";
import type { RangeId } from "@/lib/house-series";
import { feedProblem } from "@/lib/store/house-feed-text";
import { monkeyFeed } from "@/lib/store/house-feeds";
import type { ConsoleState } from "@/lib/store/state";

import { useSession } from "../ConsoleProvider";
import { SeriesPanel, type LineSpec } from "./SeriesPanel";
import { useFeed, useSelected } from "./use-feed";
import { useMarketOptions } from "./use-markets";

const NAV_LINES: readonly LineSpec[] = [{ id: "nav", metric: "nav", label: "House value", tip: "The current value of the house, made up of its cash balance plus its profit or loss on traders' open positions.", tone: "glow", area: true }];
const EXPOSURE_LINES: readonly LineSpec[] = [
  { id: "long", metric: "long", label: "Long", tip: "The total size of traders' long positions in this market. A long position profits when the price rises, and the house, as counterparty, incurs the corresponding loss.", tone: "glow", nonNegative: true, sampled: true },
  { id: "short", metric: "short", label: "Short", tip: "The total size of traders' short positions in this market. A short position profits when the price falls, and the house, as counterparty, incurs the corresponding loss.", tone: "ember", nonNegative: true, sampled: true },
];
const VOLUME_LINES: readonly LineSpec[] = [{ id: "volume", metric: "volume", label: "Latest period", tip: "This is the total value traded in this market in the most recent period on the chart, in US dollars. Opening and closing a position both count.", tone: "amber", area: true, nonNegative: true }];
const EXPOSURE_TIP = "The total size of traders' long and short positions in the selected market, in US dollars. The house is the counterparty to both sides.";
const MARKET_EXPOSURE_TIP = "The total size of traders' long and short positions in this market, in US dollars. The house is the counterparty to both sides.";
const QUEUE_LINES: readonly LineSpec[] = [{ id: "queue", metric: "withdrawal_queue", label: "Queued", tip: "The amount still owed to traders whose withdrawal requests are waiting in the queue.", tone: "amber", area: true, nonNegative: true }];

const selectNav = (s: ConsoleState) => ({ nav: fixedToNumber(s.house.nav) });
// The headline is the walked total only while the walk was complete, steady and its last read succeeded; otherwise the chart's own last bucket stands in.
const selectQueue = (s: ConsoleState) => {
  const totals = exactTotals(s.withdrawalTotals, s.queueFailed);
  return { queue: totals === null ? null : fixedToNumber(totals.remaining) };
};
const selectExposure = (s: ConsoleState): Record<string, number | null> =>
  Object.fromEntries((s.house.scan?.markets ?? []).flatMap((m) => [[`${m.market}:long`, m.long === null ? null : fixedToNumber(m.long)], [`${m.market}:short`, m.short === null ? null : fixedToNumber(m.short)]]));

/** House NAV over time, with everything below the distribution's liquidity floor shaded. The floor is read here, unless the page already holds it from its own MONKEY read (the Dashboard), with `note` saying when that read is failing. */
export function NavChart({ range, className, floor, pending }: { range?: RangeId; className?: string; floor?: { value: number | null; note: string | null }; pending?: boolean }) {
  const { store } = useSession();
  const readHere = floor === undefined;
  const monkey = useFeed(useMemo(() => (readHere ? monkeyFeed(store) : null), [readHere, store]));
  const floorText = readHere ? monkey.data?.distribution?.liquidity_floor : undefined;
  const value = readHere ? (floorText === undefined ? null : fixedToNumber(fixedFromWire(floorText))) : floor.value;
  const note = readHere ? feedProblem(monkey, "the reserve") : floor.note;
  return (
    <SeriesPanel
      title="House value"
      tip="The value of the house over time: its cash balance plus its profit or loss on traders' open positions at current prices. The shaded area lies below the reserve, and distributions to stakers are paid only from value above it."
      lines={NAV_LINES}
      markets={null}
      range={range}
      currents={useSelected(selectNav)}
      floor={value}
      note={note}
      pending={pending}
      className={className}
    />
  );
}

/** Clients' long and short notional in one market, from the node's account scans. */
export function ExposureChart({ range, className, pending, only }: { range?: RangeId; className?: string; pending?: boolean; only?: MarketId }) {
  const all = useMarketOptions();
  const markets = useMemo(() => (only === undefined ? all : all.filter((m) => m.id === only)), [all, only]);
  return (
    <SeriesPanel
      title="House exposure"
      tip={only === undefined ? EXPOSURE_TIP : MARKET_EXPOSURE_TIP}
      lines={EXPOSURE_LINES}
      markets={markets}
      range={range}
      currents={useSelected(selectExposure)}
      pending={pending}
      className={className}
    />
  );
}

/** The value traded in one market over time. */
export function VolumeChart({ market, range, className, pending }: { market: MarketId; range?: RangeId; className?: string; pending?: boolean }) {
  const all = useMarketOptions();
  const markets = useMemo(() => all.filter((m) => m.id === market), [all, market]);
  return (
    <SeriesPanel
      title="Trading volume"
      tip="This is the total value traded in this market in each period, in US dollars. Opening and closing a position both count."
      lines={VOLUME_LINES}
      markets={markets}
      range={range}
      pending={pending}
      className={className}
    />
  );
}

/**
 * What the withdrawal queue owes over time. The headline above the chart is the queue walk's
 * totals where a walk runs and is current (the House page); the Dashboard passes `walked={false}`,
 * since no walk runs there, and the chart's own last bucket stands in. Each chart takes `pending` while its page waits for the first signed answers.
 */
export function QueueChart({ range, className, walked = true, pending }: { range?: RangeId; className?: string; walked?: boolean; pending?: boolean }) {
  const totals = useSelected(selectQueue);
  return (
    <SeriesPanel
      title="Withdrawal queue"
      tip="The total amount waiting in the withdrawal queue, made up of withdrawal requests that could not be paid immediately."
      lines={QUEUE_LINES}
      markets={null}
      range={range}
      currents={walked ? totals : undefined}
      pending={pending}
      className={className}
    />
  );
}
