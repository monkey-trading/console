/** What the bets page offers for a question: whether a side can be bought, at what price, and whether a holding can be sold back now. */

import { heldQty, type BetHolding, type BetSide, type BetStrike } from "./bets";
import type { MarketId } from "./engine/types";
import { untradableText } from "./bet-words";
import type { Fixed } from "./fixed";

/** A side of a question that can be bought now, at `price` a contract, up to `capacity` more contracts (null while unknown); or why it cannot. */
export type SideOffer = { open: true; price: Fixed; capacity: Fixed | null } | { open: false; why: string };

/** Why a holding cannot be sold back now, or null when it can. */
export type SellBackBlock = string | null;

const other = (side: BetSide): BetSide => (side === "yes" ? "no" : "yes");
const named = (side: BetSide) => (side === "yes" ? "Yes" : "No");

/** How long after a fill its question waits for the account read to show it, by the server's clock, before it is offered again regardless. */
export const CONFIRM_MS = 5_000;

/** A fill on a question that the account read may not show yet: its market, what the account holds after it, and when it filled. */
export interface PendingFill {
  market: MarketId;
  held: Fixed;
  at: number;
}

/** Whether `pending` is still waiting at `nowMs` for the account read, whose holdings are `holdings`, to show it. */
export function awaitingRead(pending: PendingFill | null, holdings: readonly BetHolding[] | undefined, nowMs: number): boolean {
  return pending !== null && heldQty(holdings, pending.market) !== pending.held && nowMs - pending.at < CONFIRM_MS;
}

/**
 * Whether `side` of `strike` can be bought now: the question takes bets and has a price, the house still takes contracts of the
 * side, and the account holds none of the other side, which a buy of this one would sell back rather than add to. A question whose
 * last fill the account read does not show yet (`confirming`) offers neither side, since what the account holds is not yet known.
 */
export function sideOffer(strike: BetStrike, side: BetSide, held: BetHolding | undefined, underlying: string, confirming = false): SideOffer {
  if (strike.reason !== null) return { open: false, why: untradableText(strike.reason, underlying) };
  if (confirming) return { open: false, why: "Your last order on this question is still being recorded. You can trade it again in a moment." };
  const prices = side === "yes" ? strike.yes : strike.no;
  if (prices === null) return { open: false, why: untradableText("no_quote", underlying) };
  if (held !== undefined && held.side === other(side)) return { open: false, why: `You hold ${named(held.side)} contracts on this question. Sell them back before you buy ${named(side)}.` };
  const capacity = strike.capacity === null ? null : side === "yes" ? strike.capacity.yes : strike.capacity.no;
  if (capacity !== null && capacity <= 0n) return { open: false, why: `The house has reached its limit for ${named(side)} on this question.` };
  return { open: true, price: prices.ask, capacity };
}

/** Why `holding` cannot be sold back now: its question is past its cut-off or cannot be priced, or has not been read yet. A question that only takes sales can be sold back. */
export function sellBackBlock(holding: BetHolding, strike: BetStrike | undefined): SellBackBlock {
  if (strike === undefined) return "The current price of this bet is not yet available.";
  if (strike.reason !== null && strike.reason !== "reduce_only") return untradableText(strike.reason, holding.underlying);
  return holding.sellBack === null ? untradableText("no_quote", holding.underlying) : null;
}
