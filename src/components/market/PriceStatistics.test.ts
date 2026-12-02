/** Tests for how the correlation table words and orders its rows. */

import { describe, expect, it } from "vitest";

import type { CorrelationRow } from "@/lib/store/market-feeds";

import { describeCorrelation, orderCorrelations, tablePlaceholder } from "./PriceStatistics";

const row = (symbol: string, result: CorrelationRow["result"]): CorrelationRow => ({ market: symbol.length, symbol, result, failed: false });

describe("describeCorrelation", () => {
  it("signs a figure to two places and says why there is none otherwise", () => {
    expect(describeCorrelation(row("A", { kind: "value", value: 0.456, days: 20 }))).toBe("+0.46");
    expect(describeCorrelation(row("A", { kind: "value", value: -0.5, days: 20 }))).toBe("−0.50");
    expect(describeCorrelation(row("A", { kind: "few", days: 4 }))).toBe("Fewer than 10 shared days");
    expect(describeCorrelation(row("A", { kind: "flat", days: 20 }))).toBe("Too little price variation");
    expect(describeCorrelation(row("A", null))).toBe("Unavailable");
  });

  it("says a market's history could not be loaded when it failed and gave no figure, and keeps the figure it had otherwise", () => {
    expect(describeCorrelation({ ...row("A", null), failed: true })).toBe("History could not be loaded");
    expect(describeCorrelation({ ...row("A", { kind: "value", value: 0.456, days: 20 }), failed: true })).toBe("+0.46");
  });
});

describe("orderCorrelations", () => {
  it("puts the strongest relationship first, whichever way it points, and the rest by name", () => {
    const rows = [row("Z", null), row("B", { kind: "few", days: 2 }), row("C", { kind: "value", value: 0.2, days: 20 }), row("D", { kind: "value", value: -0.9, days: 20 })];
    expect(orderCorrelations(rows).map((r) => r.symbol)).toEqual(["D", "C", "B", "Z"]);
  });
});

describe("tablePlaceholder", () => {
  it("holds the same space, with a line of its own, while the table loads and while the server prepares price history", () => {
    const loading = tablePlaceholder("loading", 5);
    const waiting = tablePlaceholder("waiting", 5);
    expect(loading?.text).toBe("Loading correlations…");
    expect(waiting?.text).toBe("The trading server is preparing price history. The correlations will load automatically once it is ready.");
    expect(waiting?.minHeight).toBe(loading?.minHeight);
    expect(waiting?.minHeight).toBe("10.5rem");
  });

  it("caps the space it holds at 18 rem, and holds none for a feed that is ready, unavailable or failed", () => {
    expect(tablePlaceholder("waiting", 40)?.minHeight).toBe("18rem");
    for (const status of ["ready", "unavailable", "failed"] as const) expect(tablePlaceholder(status, 5)).toBeNull();
  });
});
