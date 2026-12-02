/** What a market offers a guaranteed stop at now (from V97), from its listing, its stress level and its exchange rate. */

import type { StressLevel } from "./engine/types";
import type { GuaranteeTerms } from "./guarantee-check";
import { guaranteedSpecOf } from "./levels";
import type { MarketModel } from "./models";
import { stressTermsAt } from "./pricing";
import { usdConverter } from "./ticket";

/**
 * The terms for `market`, or null where the node runs before V97 or the market's listing names none. The premium converts to USD rounded
* up at the market's FX mark (`guaranteed_premium`); null with no rate, where no premium can be shown. The stress level's multiple is the
 * parameters' while they are current, and null where they are not, which holds a guaranteed stop's distance unchecked until they are.
 */
export function guaranteeTermsOf(market: MarketModel, protocolVersion: number | null, stressLevels: readonly StressLevel[] | undefined, stress: number): GuaranteeTerms | null {
  const spec = guaranteedSpecOf(market.view, protocolVersion);
  if (spec === null) return null;
  const ownRate = market.view.quote_currency?.fx_market === market.view.id;
  const toUsdUp = ownRate && market.mark === null ? null : usdConverter(market.view, market.mark ?? 0n, "up");
  return { spec, multiplierBps: stressTermsAt(stressLevels, stress)?.sizeMultiplierBps ?? null, toUsdUp };
}
