"use client";

/** A market's figures from the trading server's latest calculation across all accounts: the long and short positions, open interest and volume. */

import { useCallback } from "react";

import type { MarketId } from "@/lib/engine/types";
import { formatUsd, type Fixed } from "@/lib/fixed";
import { groupThousands } from "@/lib/format";
import type { ConsoleState } from "@/lib/store/state";
import { formatClock } from "@/lib/time";

import { Panel, Quiet, Row } from "../house/Panel";
import { useSelected } from "../house/use-feed";

const usd = (value: Fixed | null): string => (value === null ? "—" : formatUsd(value));
const count = (value: number | null): string => (value === null ? "" : ` (${groupThousands(value)} ${value === 1 ? "position" : "positions"})`);

/** The market's long and short positions, open interest and 24-hour volume, or a line saying they are not available. */
export function MarketFigures({ market, className }: { market: MarketId; className?: string }) {
  const select = useCallback((s: ConsoleState) => {
    const row = s.house.scan?.markets.find((m) => m.market === market) ?? null;
    return { row, snapshotMs: s.house.scan?.snapshotMs ?? null, available: s.house.scan !== null };
  }, [market]);
  const { row, snapshotMs, available } = useSelected(select);
  const interest = row === null || row.long === null || row.short === null ? null : row.long + row.short;
  return (
    <Panel title="Positions" tip="The positions all traders hold in this market, not only yours, as at the most recent update. The house is the counterparty to each of them." className={className}>
      {!available || row === null ? (
        <Quiet>Position figures for this market are not yet available from this trading server.</Quiet>
      ) : (
        <>
          <dl className="space-y-1">
            <Row label="Long" tip="The total size of traders' long positions. A long position profits when the price rises, and the house, as counterparty, incurs the corresponding loss." value={<>{usd(row.long)}{count(row.longPositions)}</>} tone="glow" />
            <Row label="Short" tip="The total size of traders' short positions. A short position profits when the price falls, and the house, as counterparty, incurs the corresponding loss." value={<>{usd(row.short)}{count(row.shortPositions)}</>} tone="ember" />
            <Row label="Net" tip="Long positions minus short positions. The house holds the opposite position, so a positive net figure means the house is net short in this market." value={usd(row.net)} />
            <Row label="Open interest" tip="The total size of all open positions in this market, long and short combined, in US dollars." value={usd(interest)} />
            <Row label="Volume, 24 hours" tip="The total value traded in this market over the last 24 hours, in US dollars. Opening and closing a position both count." value={usd(row.volume)} />
          </dl>
          <p className="text-label text-fg-3">{snapshotMs === null ? "The first update has not yet completed." : `These figures were last updated at ${formatClock(snapshotMs)} UTC.`}</p>
        </>
      )}
    </Panel>
  );
}
