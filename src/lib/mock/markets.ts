/** The mock node's listed markets: their specs as `GET /v1/markets` serves them, and how each simulates. */

import { fixedFromInt, type Fixed } from "../fixed";
import type { KnockOutWire } from "../engine/knock-out-types";
import type { MarketView, SpreadTier, Tier } from "../engine/types";

/** How a market's index moves in the simulation. */
export interface SimParams {
  /** The starting index, in dollars. */
  start: Fixed;
  /** Typical move per second, in basis points. */
  volBps: number;
}

export interface ListedMarket {
  spec: Omit<MarketView, "open" | "reduce_only" | "mark" | "stress_level"> & { knock_out?: KnockOutWire };
  sim: SimParams;
}

const SESSION_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

const tiers = (bands: [number | null, number][]): Tier[] =>
  bands.map(([upTo, bps]) => ({ up_to: upTo === null ? null : String(upTo), bps }));

const MARGIN_CRYPTO = tiers([[100_000, 200], [1_000_000, 500], [null, 1_000]]);
const MARGIN_MAJOR = tiers([[500_000, 100], [2_000_000, 300], [null, 800]]);
const MARGIN_INDEX = tiers([[250_000, 200], [1_000_000, 500], [null, 1_000]]);

/** Size spread bands in tenths of a bp, from V52, as `[up to, tenths]`. */
const spreads = (bands: [number | null, number][]): SpreadTier[] =>
  bands.map(([upTo, tenths]) => ({ up_to: upTo === null ? null : String(upTo), tenth_bps: tenths }));

// The engine's dev genesis bands (`config/dev.toml`, #623's tiers with #614 D6's FX and index tenths), each doubling the one before.
const SPREAD_BTC = spreads([[2_000_000, 20], [10_000_000, 40], [null, 80]]);
const SPREAD_ETH = spreads([[1_000_000, 30], [5_000_000, 60], [null, 120]]);
const SPREAD_EUR = spreads([[10_000_000, 4], [50_000_000, 8], [null, 16]]);
const SPREAD_US500 = spreads([[5_000_000, 7], [25_000_000, 14], [null, 28]]);
const SPREAD_XAU = spreads([[2_000_000, 20], [10_000_000, 40], [null, 80]]);

// From V79 each market's minimum level distance is the engine's dev genesis's: its close-spread ceiling (`meta.ts`).
const COMMON = { house_cap_bps: 500, max_slippage_bps: 50, min_order_notional: "100", price_rules: { max_age_ms: 5_000, max_divergence_bps: 50, min_sources: 1 } } as const;

// Each market's guaranteed-stop terms are the engine's labelled dev fixtures (`config/dev.toml`), not launch values.
const GS_CRYPTO = { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 } as const;
/** ETH-USD and EUR-USD list V102's maximum distance, class stress multiples and rising premium; the other markets keep V97's flat terms. */
const GS_ETH = { ...GS_CRYPTO, max_distance_bps: 1_000, stress_multiples: { level_1_bps: 70_000, level_2_bps: 150_000 }, premium_slope_milli: 2_000 } as const;
const GS_INDEX = { premium_tenth_bps: 40, min_distance_bps: 50, gap_budget_bps: 500, cap_bps: 2_000 } as const;
const GS_GOLD = { premium_tenth_bps: 60, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 } as const;

const SPOT_MARKETS: readonly ListedMarket[] = [
  {
    spec: { id: 1, symbol: "BTC-USD", asset_class: "crypto", schedule: { kind: "always_open" }, margin_tiers: MARGIN_CRYPTO, spread_tiers: SPREAD_BTC, min_level_distance_bps: 30, guaranteed_stop: GS_CRYPTO, ...COMMON },
    sim: { start: fixedFromInt(67_420), volBps: 1.6 },
  },
  {
    spec: { id: 2, symbol: "ETH-USD", asset_class: "crypto", schedule: { kind: "always_open" }, margin_tiers: MARGIN_CRYPTO, spread_tiers: SPREAD_ETH, min_level_distance_bps: 30, guaranteed_stop: GS_ETH, ...COMMON },
    sim: { start: 2_614_800_000_000n, volBps: 2.1 },
  },
  {
    spec: {
      id: 3, symbol: "EUR-USD", asset_class: "fx", margin_tiers: MARGIN_MAJOR, spread_tiers: SPREAD_EUR, min_level_distance_bps: 17, guaranteed_stop: { premium_tenth_bps: 20, min_distance_bps: 30, gap_budget_bps: 300, cap_bps: 2000, max_distance_bps: 400, stress_multiples: { level_1_bps: 20_000, level_2_bps: 25_000 }, premium_slope_milli: 1_500 }, ...COMMON,
      schedule: { kind: "weekly", tz: "UTC", closed_dates: [], windows: [
        { open: "Mon 00:00", close: "Fri 22:00" },
      ] },
    },
    sim: { start: 1_082_400_000n, volBps: 0.45 },
  },
  {
    spec: {
      id: 4, symbol: "US500", asset_class: "index", margin_tiers: MARGIN_INDEX, spread_tiers: SPREAD_US500, min_level_distance_bps: 18, guaranteed_stop: GS_INDEX, ...COMMON,
      schedule: { kind: "weekly", tz: "UTC", closed_dates: [], windows: SESSION_DAYS.map((day) => ({ open: `${day} 14:30`, close: `${day} 21:00` })) },
    },
    sim: { start: 5_842_500_000_000n, volBps: 0.8 },
  },
  {
    spec: {
      id: 5, symbol: "XAU-USD", asset_class: "commodity", margin_tiers: MARGIN_INDEX, spread_tiers: SPREAD_XAU, min_level_distance_bps: 25, guaranteed_stop: GS_GOLD, ...COMMON,
      schedule: { kind: "weekly", tz: "UTC", closed_dates: [], windows: SESSION_DAYS.map((day) => ({ open: `${day} 01:00`, close: `${day} 21:59` })) },
    },
    sim: { start: 2_731_200_000_000n, volBps: 1.1 },
  },
];

/** The id of the first knock-out market. */
export const KNOCK_OUT_FIRST = 101;

// From V103 each market has a bull and a bear knock-out, priced by its index; the mock lists BTC-USD's, on the terms of a market that names V102's.
const BTC = SPOT_MARKETS[0];
const KNOCK_OUTS: readonly ListedMarket[] = BTC === undefined ? [] : (["bull", "bear"] as const).map((direction, n): ListedMarket => ({
  spec: { ...BTC.spec, id: KNOCK_OUT_FIRST + n, symbol: `BTC-USD-${direction === "bull" ? "BULL" : "BEAR"}`, guaranteed_stop: GS_ETH, margin_tiers: tiers([[null, 1]]), knock_out: { direction, underlying: BTC.spec.id } },
  sim: BTC.sim,
}));

export const MARKETS: readonly ListedMarket[] = [...SPOT_MARKETS, ...KNOCK_OUTS];
