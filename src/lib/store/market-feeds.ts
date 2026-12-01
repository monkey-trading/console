/** A market page's feeds: its financing series, its daily closing prices and its correlations with the other markets. */

import { EngineError } from "../engine/client";
import type { MarkEntry } from "../engine/mark-types";
import type { MarketId } from "../engine/types";
import { correlation, dailyCloses, type Correlation, type DailyClose } from "../market-stats";
import type { SeriesData } from "../house-series";
import type { FeedSpec } from "./house-stats";
import { nodeNow, seriesFeed } from "./house-feeds";
import type { ConsoleStore } from "./store";

/** How often the financing figures are read again: a day's financing is charged once a day. */
const FINANCING_EVERY_MS = 300_000;
/** How often a market's closing prices and its correlations are read again: they change once a day, and the correlations take a read of every listed market. */
const CLOSES_EVERY_MS = 1_800_000;
const CORRELATIONS_EVERY_MS = 3_600_000;
/** The days of marks one read asks for: the window, with a day either side. */
const READ_DAYS = 33;
/** The most pages one market's marks are followed over. */
const PAGE_LIMIT = 3;

/**
 * A market's daily financing, a year of it. A node that does not serve the metric answers 400 for the unknown name, which reads
 * as not served, so the page shows nothing in its place.
 */
export function financingFeed(store: ConsoleStore, market: MarketId): FeedSpec<SeriesData> {
  const series = seriesFeed(store, "financing", market, "1y");
  return {
    key: `financing:${market}`,
    everyMs: FINANCING_EVERY_MS,
    async read(previous, alive) {
      try {
        return await series.read(previous, alive);
      } catch (error) {
        if (error instanceof EngineError && error.status === 400) throw new EngineError(404, error.message);
        throw error;
      }
    },
  };
}

/** One market's daily marks over the statistics window, following the node's pages. */
async function readCloses(store: ConsoleStore, market: MarketId, alive: () => boolean): Promise<DailyClose[]> {
  const now = nodeNow(store);
  const entries: MarkEntry[] = [];
  let cursor = now - READ_DAYS * 86_400_000;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    if (page > 0 && !alive()) break;
    const answer = await store.deps.client.marks(market, "1d", cursor, now);
    entries.push(...answer.entries);
    if (answer.next === null || answer.next <= cursor) break;
    cursor = answer.next;
  }
  return dailyCloses(entries, now);
}

/** A market's closing prices over the statistics window. */
export function closesFeed(store: ConsoleStore, market: MarketId): FeedSpec<DailyClose[]> {
  return { key: `closes:${market}`, everyMs: CLOSES_EVERY_MS, read: (_previous, alive) => readCloses(store, market, alive) };
}

/** One other market's correlation with the page's market. */
export interface CorrelationRow {
  market: MarketId;
  symbol: string;
  result: Correlation | null;
}

/**
 * The market's correlation with each of `others`, read one market after another so the page never
 * asks for every market's history at once. A market whose history cannot be read has no result.
 * The read stops asking once nothing follows it.
 */
export function correlationsFeed(store: ConsoleStore, market: MarketId, others: readonly { id: MarketId; symbol: string }[]): FeedSpec<CorrelationRow[]> {
  return {
    key: `correlations:${market}`,
    everyMs: CORRELATIONS_EVERY_MS,
    async read(_previous, alive) {
      const own = await readCloses(store, market, alive);
      const rows: CorrelationRow[] = [];
      for (const other of others) {
        if (other.id === market) continue;
        if (!alive()) break;
        try {
          rows.push({ market: other.id, symbol: other.symbol, result: correlation(own, await readCloses(store, other.id, alive)) });
        } catch {
          rows.push({ market: other.id, symbol: other.symbol, result: null });
        }
      }
      return rows;
    },
  };
}
