/** What the knock-out ticket reads of the market, the account and the server's preview: the range of the level, the request to preview, and what the order says it holds back. */

import type { OrderPreviewRequest, OrderPreviewWire } from "./engine/portfolio-types";
import type { Side } from "./engine/types";
import { fixedFromWire, fixedToWire, parseFixed, type Fixed } from "./fixed";
import { guaranteeTermsOf } from "./guarantee-terms";
import { knockOutRange, type KnockOutRange } from "./knock-out";
import type { AccountModel, MarketModel } from "./models";
import type { ConsoleState } from "./store/state";
import { accountPricing } from "./tier-view";
import { currentParams } from "./ticket-figures";

/** The range the market allows the level now, from its listing, its stress level and the account's tier; null while the terms are not current or the market names none. */
export function rangeOf(state: ConsoleState, market: MarketModel, account: AccountModel | null): KnockOutRange | null {
  const knock = market.knockOut;
  const terms = currentParams(state);
  const guarantee = guaranteeTermsOf(market, state.protocolVersion, terms?.stressLevels, market.stress);
  if (knock === null || guarantee === null || guarantee.multiplierBps === null || market.mark === null) return null;
  const floorBps = accountPricing(account, terms, market.view).marginFloorBps ?? 0;
  return knockOutRange({ bull: knock.direction === "bull", price: market.mark, spec: guarantee.spec, multiplierBps: guarantee.multiplierBps, minLevelBps: market.view.min_level_distance_bps ?? 0, floorBps });
}

/** A level typed as a price: digits and at most one decimal point, above zero; null for anything else. */
export function parseLevelText(text: string): Fixed | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const level = parseFixed(trimmed);
  return level === null || level <= 0n ? null : level;
}

/** The preview the ticket asks: a buy names its level, a sell only reduces. */
export function knockOutPreviewRequest(account: string, market: number, side: Side, qty: Fixed, level: Fixed | null): OrderPreviewRequest | null {
  if (qty <= 0n || (side === "buy" && level === null)) return null;
  return { account, market, side, qty: fixedToWire(qty), reduceOnly: side === "sell", ...(side === "buy" && level !== null ? { level: fixedToWire(level) } : {}) };
}

/** A key that names a preview request, so the same order asks nothing new. */
export const knockOutPreviewKey = (r: OrderPreviewRequest): string => `${r.account}|${r.market}|${r.side}|${r.qty}|${r.reduceOnly}|${r.level ?? ""}`;

/** The price the order fills at and the figures it holds back, from the server's preview, or null while it has none for this order. */
export function knockOutFigures(answer: OrderPreviewWire | "failed" | null): { price: Fixed; margin: Fixed | null; premium: Fixed | null } | null {
  if (answer === null || answer === "failed" || answer.fill === null || answer.refused !== null) return null;
  return { price: fixedFromWire(answer.fill.price), margin: answer.knock_out === undefined ? null : fixedFromWire(answer.knock_out.margin), premium: answer.knock_out === undefined ? null : fixedFromWire(answer.knock_out.premium) };
}
