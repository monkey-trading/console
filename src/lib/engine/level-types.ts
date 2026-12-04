/**
 * Take-profit and stop-loss levels on a position (from V79), field for field as `engine_core::levels`,
 * `engine_core::command::PositionLevelsRequest` and the node's account read serialize them: each level
 * is a decimal string, left out while it is not set.
 */

import type { Address, MarketId, OrderId, RequestAuth } from "./types";

/** Which of a position's levels. */
export type LevelKind = "take_profit" | "stop_loss";

/** Why a position's levels were removed (`engine_core::levels::LevelsRemoved`); from V96 an order's trailing stop that could not attach says so. */
export type LevelsRemovedReason = "closed" | "close_all" | "take_profit" | "stop_loss" | "close_out" | "weekend_close_out" | "split" | "reversed" | "not_opened" | "too_many_trails" | "trail_unpriceable";

/** A position's take profit and stop loss, as the account read lists them by market; from V96 a trailing stop's distance in bps in place of the stop loss, and the level it stands at now. */
export interface PositionLevelsWire {
  take_profit?: string;
  stop_loss?: string;
  trail_bps?: number;
  trailing_stop?: string;
  /** From V97, whether the stop loss is guaranteed; left out otherwise. */
  guaranteed_stop?: boolean;
}

/** A market's guaranteed-stop terms (`engine_core::guaranteed_stop::GuaranteedStopSpec`). */
export interface GuaranteedStopSpecWire {
  /** The premium, in tenths of a bp of the position's value at the stop's level. */
  premium_tenth_bps: number;
  /** How far beyond the closing price a guaranteed stop must lie at stress level 0, in bps. */
  min_distance_bps: number;
  gap_budget_bps: number;
  cap_bps: number;
  /** From V102, how far beyond the closing price a guaranteed stop may lie at stress level 0, in bps; absent where the market has no maximum. */
  max_distance_bps?: number;
  /** From V102, the multiples of `min_distance_bps` (and of the maximum) at stress levels 1 and 2, in bps of one: 10000 is once. Absent, the stress table's size-spread multiple applies. */
  stress_multiples?: { level_1_bps: number; level_2_bps: number };
  /** From V102, how much the premium rate rises per bp of distance beyond the minimum distance, in milli-tenths of a bp of rate; absent, the rate is `premium_tenth_bps` at every distance. */
  premium_slope_milli?: number;
}

/** `POST /v1/positions/levels`: the position in `market` takes exactly the levels named, and one left out is removed. */
export interface PositionLevelsRequest {
  account: Address;
  market: MarketId;
  take_profit?: string;
  stop_loss?: string;
  /** From V96, a trailing stop in place of the stop loss: its distance in bps. */
  trail_bps?: number;
  /** From V97, whether the stop loss the request names is guaranteed. */
  guaranteed_stop?: boolean;
  auth?: RequestAuth;
}

/** The refusals levels add: a level closer than the market's minimum distance to `reference`, or levels before V79; from V96 a trailing stop before it, outside the market's limits, or past what its market holds. */
export type LevelReject =
  | { kind: "level_too_close"; level: string; min_distance_bps: number; reference: string }
  | { kind: "levels_unsupported" }
  | { kind: "trails_unsupported" }
  | { kind: "trail_out_of_range"; bps: number; min_bps: number; max_bps: number }
  | { kind: "too_many_trails"; max: number }
  /** From V97: a guaranteed stop the rules do not offer, with the engine's reason. */
  | { kind: "guaranteed_stop_unavailable"; reason: string }
  | { kind: "guaranteed_stop_too_close"; level: string; min_distance_bps: number; reference: string }
  /** From V102: a guaranteed stop beyond the market's maximum distance. */
  | { kind: "guaranteed_stop_too_far"; level: string; max_distance_bps: number; reference: string }
  | { kind: "guaranteed_stop_cap"; scope: "market" | "total" }
  /** From V103: a knock-out order the market does not allow, with the engine's reason. */
  | { kind: "knock_out_unavailable"; reason: string };

/** The events levels emit. */
export type LevelEvent =
  /** The levels a request, or the order whose fill left the position on its side, set; neither when a request removed them. */
  | { type: "position_levels_set"; account: Address; market: MarketId; take_profit?: string; stop_loss?: string; trail_bps?: number; guaranteed_stop?: boolean }
  /** A level the position's closing price reached: `price` is the level, and `order_id`'s fill closes the position. */
  | { type: "position_level_triggered"; account: Address; market: MarketId; level: LevelKind; price: string; order_id: OrderId }
  /** The levels removed from the position, or that an order named for a position its fill did not leave, and why. */
  | { type: "position_levels_removed"; account: Address; market: MarketId; take_profit?: string; stop_loss?: string; trail_bps?: number; guaranteed_stop?: boolean; reason: LevelsRemovedReason }
  /** From V97, a guaranteed stop fired: the position closed at `level`, where an ordinary stop would have closed at `closing_price`, the house took `shortfall` USD and the account paid `premium` USD. */
  | { type: "guaranteed_stop_filled"; account: Address; market: MarketId; level: string; closing_price: string; shortfall: string; premium: string; order_id: OrderId };
