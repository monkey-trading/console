/** From V99, the request that rests two orders as a pair, as `POST /v1/orders/oco` takes it (`engine_core::command::OcoRequest`). */

import type { Address, MarketId, OrderKind, RequestAuth, Side } from "./types";

/** One leg of a pair: a limit or stop order in `market`, naming no take profit or stop loss. */
export interface OcoLeg {
  client_id: number;
  market: MarketId;
  side: Side;
  qty: string;
  kind: Exclude<OrderKind, { kind: "market" }>;
  reduce_only?: boolean;
}

/** `POST /v1/orders/oco`: two working orders on one signature of which a fill or a cancel of either cancels the other; the legs rest, and are checked against the price, in this order. */
export interface OcoRequest {
  account: Address;
  legs: [OcoLeg, OcoLeg];
  auth?: RequestAuth;
}
