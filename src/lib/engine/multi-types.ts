/** From V101, the multi-leg order: two to ten market orders in one signed request that fill every leg or none does (`engine_core::command::MultiOrderRequest`). */

import type { Address, MarketId, Reject, RequestAuth, Side } from "./types";

/** One leg of a multi-leg order: a market order in `market`, with the price the client was shown for it (a wire decimal). */
export interface MultiLeg {
  market: MarketId;
  side: Side;
  qty: string;
  quoted: string;
}

/**
 * `POST /v1/orders/multi`: the legs run in list order as market orders of their own, in distinct markets, and the account's margin is
 * checked once on what all of them leave it. `max_slippage_bps` bounds every leg; each market's own bound caps it.
 */
export interface MultiOrderRequest {
  account: Address;
  legs: MultiLeg[];
  reduce_only?: boolean;
  max_slippage_bps?: number;
  auth?: RequestAuth;
}

/** The most legs a multi-leg order has, and the fewest. */
export const MAX_MULTI_LEGS = 10;
export const MIN_MULTI_LEGS = 2;

/** One leg's price in a preview, as an order's preview gives its fill. */
export interface MultiPreviewLeg {
  market: MarketId;
  side: Side;
  fill: { qty: string; price: string; mid: string; spread_bps: number; increases: boolean };
}

/** `GET /v1/accounts/{address}/preview/multi`: what the order would do now, were it processed next with nothing moved. */
export interface MultiPreviewWire {
  seq: number;
  account: Address;
  reduce_only: boolean;
  /** The legs that price, in list order; with a refused leg, only those before it. */
  legs: MultiPreviewLeg[];
  /** The account after every leg, or as it is now with a refused leg. */
  equity: string;
  initial_margin: string;
  maintenance_margin: string;
  /** Why the order would be rejected, with the list index of the leg it concerns, or null for the order as a whole; null when it would run. */
  refused: { leg: number | null; reason: Reject } | null;
}

/** What `previewMulti` asks about: legs as `market:side:qty` and whether every leg only reduces. */
export interface MultiPreviewRequest {
  account: Address;
  legs: { market: MarketId; side: Side; qty: string }[];
  reduceOnly: boolean;
}
