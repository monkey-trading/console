/** From V103, the knock-out markets: a bull or a bear of another market, priced by its index (`engine_core::knock_out`). */

import type { MarketId } from "./types";

/** A knock-out market's terms, as the market read names them. */
export interface KnockOutWire {
  direction: "bull" | "bear";
  /** The listed market whose price the knock-out follows. */
  underlying: MarketId;
}

/** One knock-out position as the account read gives it, in the trader's view: its level in the market's quote currency, the premium it would pay if the level were reached, and the most it can lose, both in USD and held back from free margin. */
export interface KnockOutStandingWire {
  level: string;
  premium: string;
  margin: string;
}

/** What the preview says of a knock-out buy that names a level: the level, the premium the position the order leaves would pay if it were reached, and the margin it would hold back, in USD. */
export interface KnockOutPreviewWire {
  level: string;
  premium: string;
  margin: string;
}
