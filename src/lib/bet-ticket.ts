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

/**
 * A fill the account read may not show yet: the account and the question it was in, what the account holds there after it, yes positive,
 * the command's seq, and how many account reads had started when its reply came (`BetReads.started`). A read started after the reply holds
 * the fill: the node hands each batch to the copy it answers reads from before it sends the batch's replies (`ApiState::read`; `docs/api.md`,
 * "Durable answers"). An order that may have run but gave no answer, or one that did not verify, is held the same way with neither a
 * holding nor a seq, numbered when the attempt ended.
 */
export interface PendingFill {
  account: string;
  market: MarketId;
  held: Fixed | null;
  seq: number | null;
  after: number;
}

/**
 * Whether `fill` still stands for `account`, whose read came from the read numbered `serial` (null before one lands): until a read started
 * after the fill's reply is shown, the signed fill's holding is what the account holds. Neither time nor what the read holds releases it, so
 * a read that fails or lags, or one that crossed an earlier order, leaves the fill in force; a fill of another account does not stand.
 */
export function pendingStands(fill: PendingFill, account: string | null, serial: number | null): boolean {
  return account !== null && fill.account === account.toLowerCase() && (serial === null || serial <= fill.after);
}

/** The fills of `fills` that still stand for `account`, whose read came from the read numbered `serial`. */
export function standingFills(fills: readonly PendingFill[], account: string | null, serial: number | null): PendingFill[] {
  return fills.filter((fill) => pendingStands(fill, account, serial));
}

/**
 * `fills` with `fill` in place of an earlier fill of its account and question, or left as they are when a later command's is already there.
 * An order with no answer holds its question's every order until a read shows it, so it follows every fill there and comes before any.
 */
export function withFill(fills: readonly PendingFill[], fill: PendingFill): readonly PendingFill[] {
  const same = (held: PendingFill) => held.account === fill.account && held.market === fill.market;
  const { seq } = fill;
  if (seq !== null && fills.some((held) => same(held) && held.seq !== null && held.seq > seq)) return fills;
  return [...fills.filter((held) => !same(held)), fill];
}

/** What the account holds in `market`, yes positive and no negative, as far as the page knows: its standing fill's holding, else the read's; null while an order there may have run with no answer. */
export function knownQty(market: MarketId, holdings: readonly BetHolding[] | undefined, standing: readonly PendingFill[]): Fixed | null {
  const fill = standing.find((held) => held.market === market);
  return fill === undefined ? heldQty(holdings, market) : fill.held;
}

/**
 * Whether `side` of `strike` can be bought now: the question takes bets and has a price, the house still takes contracts of the side, and
 * the account, which holds `held` there (yes positive, no negative), holds none of the other side, which a buy of this one would sell back
 * rather than add to. While what it holds there is not known (`held` null), neither side is offered.
 */
export function sideOffer(strike: BetStrike, side: BetSide, held: Fixed | null, underlying: string): SideOffer {
  if (strike.reason !== null) return { open: false, why: untradableText(strike.reason, underlying) };
  if (held === null) return { open: false, why: "The result of your last order on this question is not yet known, so no bet can be placed on it until your account has been updated." };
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
