/** The basket order (from V101): two to ten market orders in distinct markets on one signed request, every leg filled or none. */

import { MAX_MULTI_LEGS, MIN_MULTI_LEGS, type MultiPreviewRequest } from "./engine/multi-types";
import type { MarketId, Side } from "./engine/types";
import { fixedToWire, type Fixed } from "./fixed";
import { parseSize } from "./ticket";

/** The protocol version from which the node takes a multi-leg order (V101). */
export const BASKET_PROTOCOL = 101;

/** Whether the node takes a basket: it runs V101 or later. */
export const offeredBasket = (protocolVersion: number | null): boolean => protocolVersion !== null && protocolVersion >= BASKET_PROTOCOL;

/** The slippage bound every leg is sent under, capped at each market's own. */
export const BASKET_SLIPPAGE_BPS = 25;

/** One row of the form: the market chosen, if any, the side and the size as typed. */
export interface BasketRow {
  key: number;
  market: MarketId | null;
  side: Side;
  size: string;
}

/** A row the form fills in. */
export const emptyRow = (key: number, side: Side = "buy"): BasketRow => ({ key, market: null, side, size: "" });

export interface BasketLeg {
  market: MarketId;
  side: Side;
  qty: Fixed;
}

export type BasketCheck = { ok: true; legs: BasketLeg[] } | { ok: false; problem: string };

/** What the rows come to as an order, or the one thing to put right first. */
export function checkBasket(rows: readonly BasketRow[]): BasketCheck {
  if (rows.length < MIN_MULTI_LEGS) return { ok: false, problem: "Add at least two markets." };
  if (rows.length > MAX_MULTI_LEGS) return { ok: false, problem: `A basket has at most ${MAX_MULTI_LEGS} markets.` };
  const legs: BasketLeg[] = [];
  for (const row of rows) {
    if (row.market === null) return { ok: false, problem: "Choose a market for every row." };
    const size = parseSize(row.size);
    if (size.kind === "refused") return { ok: false, problem: size.message };
    if (size.kind === "empty" || size.qty <= 0n) return { ok: false, problem: "Enter a size for every row." };
    legs.push({ market: row.market, side: row.side, qty: size.qty });
  }
  if (new Set(legs.map((leg) => leg.market)).size < legs.length) return { ok: false, problem: "Each market can appear only once." };
  return { ok: true, legs };
}

/** The preview the legs ask for. */
export const previewOf = (account: string, legs: readonly BasketLeg[], reduceOnly = false): MultiPreviewRequest => ({ account, legs: legs.map((leg) => ({ market: leg.market, side: leg.side, qty: fixedToWire(leg.qty) })), reduceOnly });

/** A key that names a preview request, so the same legs ask nothing new. */
export const previewKeyOf = (request: MultiPreviewRequest): string => `${request.account}|${request.reduceOnly}|${request.legs.map((leg) => `${leg.market}:${leg.side}:${leg.qty}`).join(",")}`;
