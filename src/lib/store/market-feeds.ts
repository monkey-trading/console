/** A market page's feeds: its financing series, its daily closing prices and its correlations with the other markets. */

import { EngineError } from "../engine/client";
import type { MarkEntry } from "../engine/mark-types";
import type { MarketId } from "../engine/types";
import { correlation, dailyCloses, type Correlation, type DailyClose } from "../market-stats";
import type { SeriesData } from "../house-series";
import { MAX_BACKOFF_MS, ReadInterrupted, WAITING_RETRY_MS, type FeedSpec } from "./house-stats";
import { nodeNow, seriesFeed } from "./house-feeds";
import type { ConsoleStore } from "./store";

/** How often the financing figures are read again: a day's financing is charged once a day. */
const FINANCING_EVERY_MS = 300_000;
/**
 * How long a market's closing prices are kept before they are read again, and how often the page's
 * statistics are worked again: the prices change once a day, and a market's history is read at most
 * once in this time however many pages use it.
 */
const HISTORY_EVERY_MS = 3_600_000;
/** The days of marks one read asks for: the window, with a day either side. */
const READ_DAYS = 33;
/** How long a failed read is held before the market is asked again: the pace a feed keeps for a server still preparing history, or for any other failure. */
const retryAfterMs = (error: unknown): number => (error instanceof EngineError && error.status === 503 ? WAITING_RETRY_MS : MAX_BACKOFF_MS);
/** The most pages one market's marks are followed over. */
const PAGE_LIMIT = 3;

/**
 * Every feed here is keyed by the verified `enclave` whose answers it holds: a different enclave answers
 * afresh, as the console does for any read that keeps signed answers, and nothing the replaced one signed
 * is read again as the new one's.
 *
 * A market's daily financing, a year of it. A node that does not serve the metric answers 400 for the unknown name, which reads
 * as not served, so the page shows nothing in its place.
 */
export function financingFeed(store: ConsoleStore, market: MarketId, enclave: string | null): FeedSpec<SeriesData> {
  const series = seriesFeed(store, "financing", market, "1y");
  return {
    key: `financing:${market}:${enclave ?? "-"}`,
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

/** A market's daily marks over the statistics window, following the server's pages. */
async function fetchCloses(store: ConsoleStore, market: MarketId): Promise<DailyClose[]> {
  const now = nodeNow(store);
  const entries: MarkEntry[] = [];
  let cursor = now - READ_DAYS * 86_400_000;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const answer = await store.deps.client.marks(market, "1d", cursor, now);
    entries.push(...answer.entries);
    if (answer.next === null || answer.next <= cursor) break;
    cursor = answer.next;
  }
  return dailyCloses(entries, now);
}

/**
 * Each market's closing prices as last read, kept for `HISTORY_EVERY_MS`. Every page and feed reads a
 * market's history through here, so no market is asked for its history more than once in that time,
 * however many pages are visited and whatever the feeds that follow them are doing. A read that fails
 * keeps its error until `retryAfterMs` has passed, so a failing market is not asked again before then
 * by any page, and a read in progress is shared.
 */
class CloseHistories {
  private readonly held = new Map<string, { until: number; outcome: { closes: DailyClose[] } | { error: unknown } }>();
  private readonly reading = new Map<string, Promise<DailyClose[]>>();

  constructor(private readonly store: ConsoleStore) {}

  /** The market's closing prices as the `enclave` that signed them gave them. */
  closes(market: MarketId, enclave: string | null): Promise<DailyClose[]> {
    const key = `${enclave ?? "-"}:${market}`;
    const now = nodeNow(this.store);
    const kept = this.held.get(key);
    if (kept !== undefined && now < kept.until) return "error" in kept.outcome ? Promise.reject(kept.outcome.error) : Promise.resolve(kept.outcome.closes);
    const reading = this.reading.get(key);
    if (reading !== undefined) return reading;
    const read = fetchCloses(this.store, market)
      .then(
        (closes) => {
          this.held.set(key, { until: now + HISTORY_EVERY_MS, outcome: { closes } });
          return closes;
        },
        (error: unknown) => {
          this.held.set(key, { until: now + retryAfterMs(error), outcome: { error } });
          throw error;
        },
      )
      .finally(() => this.reading.delete(key));
    this.reading.set(key, read);
    return read;
  }
}

const byStore = new WeakMap<ConsoleStore, CloseHistories>();

/** The histories one console session keeps. */
function historiesOf(store: ConsoleStore): CloseHistories {
  let kept = byStore.get(store);
  if (kept === undefined) {
    kept = new CloseHistories(store);
    byStore.set(store, kept);
  }
  return kept;
}

/** A market's closing prices over the statistics window. */
export function closesFeed(store: ConsoleStore, market: MarketId, enclave: string | null): FeedSpec<DailyClose[]> {
  return { key: `closes:${market}:${enclave ?? "-"}`, everyMs: HISTORY_EVERY_MS, read: () => historiesOf(store).closes(market, enclave) };
}

/** One other market's correlation with the page's market. */
export interface CorrelationRow {
  market: MarketId;
  symbol: string;
  /** Null when the market has none yet, whether because its history could not be read or because it has not been read. */
  result: Correlation | null;
  /** True when the history could not be read at the last attempt, so `result` is from an earlier one or null. */
  failed: boolean;
}

/**
 * The market's correlation with each of `others`, read one market after another so the page never
 * asks for every market's history at once. A market whose history cannot be read keeps the figure it
 * had, marked failed, and is read again at the next scan. A scan stopped part-way throws
 * `ReadInterrupted`, so no half-finished table is kept, and the markets it had read are not read again.
 */
export function correlationsFeed(store: ConsoleStore, market: MarketId, others: readonly { id: MarketId; symbol: string }[], enclave: string | null): FeedSpec<CorrelationRow[]> {
  const history = historiesOf(store);
  return {
    key: `correlations:${market}:${enclave ?? "-"}:${others.map((o) => o.id).join(",")}`,
    everyMs: HISTORY_EVERY_MS,
    async read(previous, alive) {
      const own = await history.closes(market, enclave);
      const rows: CorrelationRow[] = [];
      for (const other of others) {
        if (other.id === market) continue;
        if (!alive()) throw new ReadInterrupted();
        try {
          rows.push({ market: other.id, symbol: other.symbol, result: correlation(own, await history.closes(other.id, enclave)), failed: false });
        } catch (error) {
          store.noteAccess(error);
          rows.push({ market: other.id, symbol: other.symbol, result: previous?.find((row) => row.market === other.id)?.result ?? null, failed: true });
        }
      }
      return rows;
    },
  };
}
