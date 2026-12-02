/** Tests for the address of a market's page. */

import { describe, expect, it } from "vitest";

import { marketHref, symbolOf } from "./market-link";

describe("a market's page address", () => {
  it("names the symbol in the query and reads it back", () => {
    expect(marketHref("BTC-USD")).toBe("/markets?symbol=BTC-USD");
    expect(symbolOf("BTC-USD")).toBe("BTC-USD");
  });

  it("escapes what is not a symbol and reads none back", () => {
    expect(marketHref("A B&c")).toBe("/markets?symbol=A%20B%26c");
    for (const value of [null, "", "A B", "BTC/USD", "<script>", "A".repeat(33)]) expect(symbolOf(value)).toBeNull();
  });
});
