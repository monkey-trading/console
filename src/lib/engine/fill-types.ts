/** A fill as the engine serializes it (`engine_core::event`), carried by the `fill` event. */

import type { Address, MarketId, OrderId, Side } from "./types";

export interface Fill {
  account: Address;
  order_id: OrderId;
  market: MarketId;
  side: Side;
  qty: string;
  price: string;
  index: string;
  spread_bps: number;
  realised_pnl: string;
  /** The exchange rate the fill's realised profit or loss converted to USD at, in USD per unit of the market's quote currency; absent in a market quoted in USD. */
  fx_index?: string;
  profit_fee: string;
  /** From V55, for a fill that closes some of a position: the hold of the slice it closes and the fee rate a gain on it paid. */
  hold_ms?: number;
  profit_fee_bps?: number;
  position: string;
  liquidation: boolean;
}
