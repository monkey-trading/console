/** Tests for what a market offers a guaranteed stop at: its listing, its stress level and its exchange rate. */

import { describe, expect, it } from "vitest";

import type { MarketModel } from "./models";
import { guaranteeTermsOf } from "./guarantee-terms";
import { fixedFromInt, parseFixed } from "./fixed";
import { btcAt, quotedIn } from "./ticket-fixtures";

const SPEC = { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 };
const LEVELS = [{ min_spread_bps: 0, size_spread_multiplier_bps: 10_000 }, { min_spread_bps: 1, size_spread_multiplier_bps: 25_000 }] as never;
const listed = (market: MarketModel): MarketModel => ({ ...market, view: { ...market.view, guaranteed_stop: SPEC } });

describe("guaranteeTermsOf", () => {
  it("offers the listing's terms from V97, with the stress level's multiple, and nothing before it or for a market that lists none", async () => {
    const btc = listed(await btcAt(100_000));
    expect(guaranteeTermsOf(btc, 97, LEVELS, 0)).toMatchObject({ spec: SPEC, multiplierBps: 10_000 });
    expect(guaranteeTermsOf(btc, 97, LEVELS, 1)?.multiplierBps).toBe(25_000);
    expect(guaranteeTermsOf(btc, 97, undefined, 1)?.multiplierBps).toBe(10_000);
    expect(guaranteeTermsOf(btc, 96, LEVELS, 0)).toBeNull();
    expect(guaranteeTermsOf(btc, null, LEVELS, 0)).toBeNull();
    const none = await btcAt(100_000);
    expect(guaranteeTermsOf({ ...none, view: { ...none.view, guaranteed_stop: undefined } }, 97, LEVELS, 0)).toBeNull();
  });

  it("converts a premium to USD rounded up at the market's exchange rate, and offers none without a rate", async () => {
    const eur = listed(await quotedIn("eur", 1, "1.08", 3));
    const usd = guaranteeTermsOf(eur, 97, LEVELS, 0)?.toUsdUp;
    expect(usd?.(fixedFromInt(100))).toBe(fixedFromInt(108));
    expect(usd?.(parseFixed("0.000000001") ?? 0n)).toBe(2n);
    expect(guaranteeTermsOf(listed(await quotedIn("eur", 1, null, 3)), 97, LEVELS, 0)?.toUsdUp).toBeNull();
    expect(guaranteeTermsOf(listed(await btcAt(100_000)), 97, LEVELS, 0)?.toUsdUp?.(5n)).toBe(5n);
  });
});
