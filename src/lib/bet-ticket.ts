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

/** A fill the account read may not show yet: the account and the question it was in, what the read held there when the order was sent, and what the account holds after the fill. */
export interface PendingFill {
  account: string;
  market: MarketId;
  before: Fixed;
  held: Fixed;
}

/**
 * Whether `pending` still stands for `account` against the read's `holdings`: until the read moves from what it held when the order was sent,
 * which shows it has read the fill or something newer, the signed fill's holding is what the account holds. No time releases it, so a read
 * that fails or lags leaves the fill in force; a fill of another account (the terminal acting for another) does not stand.
 */
export function pendingStands(pending: PendingFill, account: string | null, holdings: readonly BetHolding[] | undefined): boolean {
  return account !== null && pending.account === account.toLowerCase() && heldQty(holdings, pending.market) === pending.before;
}

/** The fills of `fills` that still stand for `account`, each question's on its own, so one question's fill never releases another's. */
export function standingFills(fills: readonly PendingFill[], account: string | null, holdings: readonly BetHolding[] | undefined): PendingFill[] {
  return fills.filter((fill) => pendingStands(fill, account, holdings));
}

/** `fills` with `fill` in place of an earlier fill of its account and question, which it follows on from. */
export function withFill(fills: readonly PendingFill[], fill: PendingFill): PendingFill[] {
  return [...fills.filter((held) => held.account !== fill.account || held.market !== fill.market), fill];
}

/** What the account holds in `market`, yes positive and no negative, as far as the page knows: its standing fill's holding, else the read's. */
export function knownQty(market: MarketId, holdings: readonly BetHolding[] | undefined, standing: readonly PendingFill[]): Fixed {
  return standing.find((fill) => fill.market === market)?.held ?? heldQty(holdings, market);
}

/**
 * Whether `side` of `strike` can be bought now: the question takes bets and has a price, the house still takes contracts of the side, and
 * the account, which holds `held` there (yes positive, no negative), holds none of the other side, which a buy of this one would sell back
 * rather than add to.
 */
export function sideOffer(strike: BetStrike, side: BetSide, held: Fixed, underlying: string): SideOffer {
  if (strike.reason !== null) return { open: false, why: untradableText(strike.reason, underlying) };
  const prices = side === "yes" ? strike.yes : strike.no;
  if (prices === null) return { open: false, why: untradableText("no_quote", underlying) };
  const heldSide: BetSide | null = held > 0n ? "yes" : held < 0n ? "no" : null;
  if (heldSide === other(side)) return { open: false, why: `You hold ${named(heldSide)} contracts on this question. Sell them back before you buy ${named(side)}.` };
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
