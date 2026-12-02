/** What a market offers a guaranteed stop at now (from V97), from its listing, its stress level and its exchange rate. */

import type { StressLevel } from "./engine/types";
import { fixedFromWire, SCALE, type Fixed } from "./fixed";
import { mulRounded, roundDiv } from "./fixed-rounding";
import type { GuaranteeTerms } from "./guarantee-check";
import { guaranteedSpecOf } from "./levels";
import type { MarketModel } from "./models";
import { stressTermsAt } from "./pricing";

/**
 * The terms for `market`, or null where the node runs before V97 or the market's listing names none. The premium converts to USD rounded
 * up at the market's FX mark (`guaranteed_premium`); null with no rate, where no premium can be shown. The stress level's multiple is the
 * parameters' while they are current, and one times where they are not, which the node's own check then widens.
 */
export function guaranteeTermsOf(market: MarketModel, protocolVersion: number | null, stressLevels: readonly StressLevel[] | undefined, stress: number): GuaranteeTerms | null {
  const spec = guaranteedSpecOf(market.view, protocolVersion);
  if (spec === null) return null;
  const currency = market.view.quote_currency;
  const fx = currency === undefined ? null : currency.fx_market === market.view.id ? market.mark : market.view.fx_mark == null ? null : fixedFromWire(market.view.fx_mark);
  const toUsdUp = (amount: Fixed): Fixed => (currency === undefined || fx === null ? amount : currency.currency === "jpy" ? roundDiv(amount * SCALE, fx, "up") : mulRounded(amount, fx, "up"));
  return { spec, multiplierBps: stressTermsAt(stressLevels, stress)?.sizeMultiplierBps ?? 10_000, toUsdUp: currency !== undefined && fx === null ? null : toUsdUp };
}
