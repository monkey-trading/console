/**
 * Holds the console to naming no price source to a trader (monkey-trading/console#631): no source file the app is built
 * from names a market-data vendor or an exchange the trading server takes prices from, and no message about a missing
 * price names the venue the server reports, whatever the server calls it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import type { MarketPricing, SourceState } from "@/lib/engine/pricing-types";
import type { ServerRead, ServerStatus, UnpricedReason, VenueState } from "@/lib/engine/status-types";
import { serverLine } from "@/lib/server-status";
import { noPriceClose, noPriceRefusal, unpricedWhy } from "@/lib/unpriced";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

/** The server's names for the sources the engine's feeds take prices from, and the volatility source its bets read. */
const SOURCES = ["alpaca", "bitstamp", "cme", "coinbase", "deribit", "kraken", "massive", "tradermade"];
/** A venue from a newer server than this app knows. */
const UNKNOWN = "newvenue";
/** Any of them in a message, in any case. */
const NAMED = new RegExp(`\\b(${SOURCES.join("|")})\\b|${UNKNOWN}`, "i");
/** Any of them in a source file, where "massive" counts only as the vendor's name or a quoted id, as the word is also English. */
const WRITTEN = [new RegExp(`\\b(${SOURCES.filter((name) => name !== "massive").join("|")})\\b|${UNKNOWN}`, "i"), /\bMassive\b|["'`]massive["'`]/];

const VENUE_STATES: Record<VenueState, VenueState> = { not_expected: "not_expected", quoting: "quoting", stale: "stale", silent: "silent", delayed: "delayed", down: "down", off: "off" };
const SOURCE_STATES: Record<SourceState, SourceState> = {
  counts: "counts", diverging: "diverging", stale: "stale", silent: "silent", delayed: "delayed", down: "down", off: "off", not_expected: "not_expected", never_quoted: "never_quoted",
};
const REASONS: Record<UnpricedReason, UnpricedReason> = { too_few_sources: "too_few_sources", diverging: "diverging", out_of_range: "out_of_range" };

/** Every `.ts` and `.tsx` file under `dir` but the tests. */
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("price sources", () => {
  it("are named in no source file the app is built from", () => {
    const named = files(SRC).flatMap((path) => readFileSync(path, "utf8").split("\n").flatMap((line, index) => (WRITTEN.some((pattern) => pattern.test(line)) ? [`${relative(ROOT, path)}:${index + 1}: ${line.trim()}`] : [])));
    expect(named).toEqual([]);
  });

  it("are named in no server line for a market without a price, whatever the venue, its state and the server's reason", () => {
    const status: ServerStatus = { as_of_ms: 1, takes_orders: true, holds: [], trusted_time: { state: "sampled", last_sample_ms: 1 }, venues: [], unpriced_markets: [] };
    const venue = (name: string, state: VenueState) => ({ venue: name, connections: 1, state, symbols: [{ symbol: "BTC-USD", market: 1, state }] });
    const lines = [...SOURCES, UNKNOWN].flatMap((name) =>
      Object.values(VENUE_STATES).flatMap((state) =>
        Object.values(REASONS).map((reason) => {
          // Beside a venue that quotes the market, so the market is one the line names whatever this venue's state.
          const venues = [venue(name, state), venue(name === UNKNOWN ? "kraken" : UNKNOWN, "quoting")];
          const server: ServerRead = { kind: "signed", status: { ...status, venues, unpriced_markets: [{ market: 1, symbol: "BTC-USD", reason, fresh_sources: 0, min_sources: 1 }] } };
          return serverLine("live", server, null);
        }),
      ),
    );
    expect(lines).not.toContain(null);
    expect(lines.flatMap((line) => (line === null ? [] : [`${line.lead} ${line.rest}`])).filter((text) => NAMED.test(text))).toEqual([]);
  });

  it("are named in no explanation or refusal for a market without a price, whatever the source, its state and the server's reason", () => {
    const source = (name: string, state: SourceState) => ({ source: name, state, last_quote_ms: 1, age_ms: 0 });
    const texts = [...SOURCES, UNKNOWN].flatMap((name) =>
      Object.values(SOURCE_STATES).flatMap((state) =>
        Object.values(REASONS).flatMap((reason) => {
          const pricing: MarketPricing = { priced: false, unpriced: reason, as_of_ms: 1, fresh_sources: 0, min_sources: 1, sources: [source(name, state), source(UNKNOWN, "counts")] };
          return [unpricedWhy(pricing) ?? "", noPriceRefusal(pricing), noPriceClose("BTC-USD", pricing)];
        }),
      ),
    );
    expect(texts.filter((text) => NAMED.test(text))).toEqual([]);
  });
});
