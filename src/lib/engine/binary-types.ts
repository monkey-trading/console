/**
 * From V107, binary options: yes or no bets on where an underlying's index settles at an expiry, field for field as
 * `crates/node/src/api/binaries.rs` and `engine_core::binary` serialize them. Prices and amounts are decimal strings
 * in USD a contract pays 1 of, times are Unix milliseconds, and a holding's sign is the engine's: yes positive, no
 * negative.
 */

import type { Address, MarketId, Side } from "./types";

/** An expiry's kind: the daily at 08:00 UTC, or the weekly on Fridays at 08:00 UTC. */
export type BinaryExpiryKind = "daily" | "weekly";

/** Why a strike takes no order now; `reduce_only` still takes the sale of what is held. */
export type BinaryUntradable = "past_cutoff" | "no_level" | "stale_level" | "no_index" | "no_quote" | "reduce_only";

/** One side's prices: a buy pays `ask`, a sale back receives `bid`. */
export interface BinaryPriceWire {
  bid: string;
  ask: string;
  mid: string;
}

/** One strike of `GET /v1/binaries`: the market a bet is ordered in and its prices. */
export interface BinaryStrikeWire {
  market: MarketId;
  symbol: string;
  strike: string;
  /** Absent while the strike has no quote. */
  yes?: BinaryPriceWire;
  /** One less the yes prices on the other side of the spread; absent with `yes`. */
  no?: BinaryPriceWire;
  tradable: boolean;
  reason?: BinaryUntradable;
  /** The whole contracts a buy of each side still takes under the caps; absent while the strike takes no buy. */
  capacity?: { yes: string; no: string };
}

/** One listed expiry of an underlying. */
export interface BinaryExpiryWire {
  kind: BinaryExpiryKind;
  expiry_ms: number;
  /** From this time nothing trades until settlement. */
  cutoff_ms: number;
  settlement_window_start_ms: number;
  settlement_window_ms: number;
  strikes: BinaryStrikeWire[];
}

/** The operator's volatility level an underlying's bets are priced from. */
export interface BinaryVolatilityWire {
  level_bps: number;
  set_at_ms: number;
  staleness_ms: number;
  shortest_staleness_ms: number;
  /** While false, nothing on the underlying trades. */
  prices: boolean;
  prices_until_ms: number;
  floor_bps: number;
  ceiling_bps: number;
}

/** One underlying and the ladders listed on it. */
export interface BinaryUnderlyingWire {
  market: MarketId;
  symbol: string;
  /** Whether the parameters still name it; a strike already listed runs to its expiry either way. */
  named: boolean;
  /** Absent until a level is set. */
  volatility?: BinaryVolatilityWire;
  vol_range?: { min_bps: number; max_bps: number };
  expiries: BinaryExpiryWire[];
}

/** `GET /v1/binaries`. */
export interface BinariesView {
  now_ms: number;
  price_tick_bps?: number;
  min_set_interval_ms: number;
  underlyings: BinaryUnderlyingWire[];
}

/** One holding in the account read's `binaries`, keyed by its strike's market id, as its holder reads it. */
export interface BinaryHoldingWire {
  symbol: string;
  strike: string;
  expiry_ms: number;
  side: "yes" | "no";
  contracts: string;
  /** What was paid for each contract: the yes price, or one less it for a no holding. */
  paid_per_contract: string;
  /** What selling the whole holding back pays now; absent while the strike has no quote. */
  sell_back?: string;
  /** What the holding pays if it wins: 1 a contract. */
  payout_if_wins: string;
}

/**
 * The bet a history row is on, as `binary_filled` and `binary_payout` carry it, so a settled strike's row still names its question:
 * the market whose index it settles on and its symbol (`null` once that market is no longer listed), the strike, the expiry and, for
 * a strike taken from a snapshot's state, no `listed`. The row itself is `null` when the node holds no terms for the strike.
 */
export type HistoryQuestion = { underlying: MarketId; underlying_symbol: string | null; kind: BinaryExpiryKind; strike: string; expiry_ms: number; listed?: string; market: MarketId };

/** The events binaries emit. */
export type BinaryEvent =
  /** A strike the engine listed. */
  | { type: "binary_listed"; market: MarketId; underlying: MarketId; kind: BinaryExpiryKind; strike: string; expiry_ms: number }
  /** Contracts bought, sold back or opened as no, at the yes `price`; `cash` is negative when paid in, and `held` is what the account holds after it. */
  | { type: "binary_filled"; account: Address; market: MarketId; side: Side; qty: string; price: string; cash: string; held: string; question?: HistoryQuestion | null }
  /** A strike settled or, with `void`, cancelled and refunded, over its holders' payouts. */
  | { type: "binary_settled"; market: MarketId; strike: string; expiry_ms: number; average: string | null; yes: boolean; void: boolean; holders: number; paid: string; payouts_root: string }
  /** What one holder was paid at a strike's settlement: the history lists it, and no command logs it. */
  | { type: "binary_payout"; account: Address; market: MarketId; qty: string; payout: string; question?: HistoryQuestion | null };

/** A bet the binary rules refuse, with the engine's reason. */
export type BinaryReject = { kind: "binary_unavailable"; reason: string };
