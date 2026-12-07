/**
 * A bet in the mock: the ordinary market order in a strike's market (the engine's V107 `binary::order`). A buy takes
 * yes up, or reduces no, at the ask; a sell takes no up, at one less the bid, or reduces yes. The price paid leaves the
 * account's cash at once, and a sale back pays the bid whatever was paid.
 */

import type { EngineEvent, OrderRequest, Reject } from "../engine/types";
import { divFixedDown, fixedToWire, mulFixed, parseFixed, SCALE, type Fixed } from "../fixed";
import { MAX_INPUT } from "../levels";
import { collateralOf, cutoffOf, levelFresh, questionOfStrike, strikeCap, strikeQuote, strikeTerms, binaryIndex } from "./binary-quotes";
import type { BinaryHolding, MockStrike, StrikeBook } from "./binaries-state";
import { withdrawable } from "./funds";
import type { AccountState, MockState } from "./state";

/** The strike's holdings after a fill: the account's holding, the cash it pays in and is paid out, and the strike's book. */
interface Booking {
  after: BinaryHolding;
  opens: boolean;
  paidIn: Fixed;
  paidOut: Fixed;
  book: StrikeBook;
}

/** Why the strike has no quote, as the engine's `binary_quote` says it. */
function noQuoteReason(state: MockState, strike: MockStrike): string {
  if (!levelFresh(state, strikeTerms(strike))) return "the volatility level is stale";
  return binaryIndex(state, strike.underlying) === null ? "the underlying has no index" : "no quote: SpreadTooWide";
}

/** The order as the engine's `check_binary_order` reads it before it prices, or why it refuses it: a market order, of whole contracts, quoting a yes price in (0, 1). */
function orderShape(req: OrderRequest): { qty: Fixed; quoted: Fixed; maxSlippageBps: number | undefined } | string {
  if (req.kind.kind !== "market") return "a binary takes market orders only";
  if (req.take_profit !== undefined || req.stop_loss !== undefined || req.trail_bps !== undefined || req.guaranteed_stop === true) return "a binary takes no level";
  const qty = parseFixed(req.qty);
  if (qty === null || qty <= 0n || qty % SCALE !== 0n || qty > MAX_INPUT) return "a binary is bought in whole contracts of at least one";
  const quoted = parseFixed(req.kind.quoted);
  if (quoted === null || quoted <= 0n || quoted >= SCALE) return "the quoted yes price is between 0 and 1";
  return { qty, quoted, maxSlippageBps: req.kind.max_slippage_bps };
}

/** The holding and book after `qty` contracts move the holding by `delta` at `bid` and `ask`, or why the order would turn yes into no. */
function book(held: BinaryHolding, qty: Fixed, buy: boolean, bid: Fixed, ask: Fixed, before: StrikeBook): Booking | string {
  const delta = buy ? qty : -qty;
  const newQty = held.qty + delta;
  if (held.qty !== 0n && newQty !== 0n && held.qty > 0n !== newQty > 0n) return "a sell does not turn yes into no, nor a buy no into yes: close first";
  const abs = (value: Fixed) => (value < 0n ? -value : value);
  const next = { ...before };
  if (abs(newQty) > abs(held.qty)) {
    // Opens or adds: yes at the ask, no at one less the bid; the entry averages in the house's favour, a yes entry down and so a no entry up.
    const paidIn = mulFixed(qty, buy ? ask : SCALE - bid);
    const perHeld = divFixedDown(collateralOf(held) + paidIn, abs(newQty));
    const after = { qty: newQty, entry: buy ? perHeld : SCALE - perHeld };
    const added = collateralOf(after) - collateralOf(held);
    if (buy) Object.assign(next, { yes: next.yes + qty, yesPaid: next.yesPaid + added });
    else Object.assign(next, { no: next.no + qty, noPaid: next.noPaid + added });
    return { after, opens: true, paidIn, paidOut: 0n, book: next };
  }
  const yes = held.qty > 0n;
  const paidOut = mulFixed(qty, yes ? bid : SCALE - ask);
  const released = mulFixed(qty, yes ? held.entry : SCALE - held.entry);
  if (yes) Object.assign(next, { yes: next.yes - qty, yesPaid: next.yesPaid - released });
  else Object.assign(next, { no: next.no - qty, noPaid: next.noPaid - released });
  return { after: { qty: newQty, entry: held.entry }, opens: false, paidIn: 0n, paidOut, book: next };
}

/** Which of the strike's caps a fill from `before` to `after` passes: none may rise past its cap. The engine's per-expiry cap is not modelled. */
function capRefusal(state: MockState, strike: MockStrike, before: StrikeBook, after: StrikeBook): string | null {
  const over = (now: Fixed, then: Fixed, cap: Fixed) => now > cap && now > then;
  const larger = (book: StrikeBook) => (book.yes > book.no ? book.yes : book.no);
  if (over(larger(after), larger(before), strikeTerms(strike)[strike.kind].maxContracts)) return "the strike's payout ceiling is reached";
  const loss = (book: StrikeBook) => (book.yes - book.yesPaid > book.no - book.noPaid ? book.yes - book.yesPaid : book.no - book.noPaid);
  return over(loss(after), loss(before), strikeCap(state, strike)) ? "the strike's share of the house's capital is reached" : null;
}

/** An order in a strike's market, filled at the live quote or refused with the engine's reason: `order_accepted` and `binary_filled`, or `order_rejected`. */
export function binaryOrderEvents(state: MockState, req: OrderRequest, account: AccountState, strike: MockStrike): EngineEvent[] {
  const reject = (reason: string): EngineEvent[] => [{ type: "order_rejected", account: req.account, client_id: req.client_id, reason: { kind: "binary_unavailable", reason } satisfies Reject }];
  const shape = orderShape(req);
  if (typeof shape === "string") return reject(shape);
  const { qty, quoted } = shape;
  if (state.now >= cutoffOf(strike)) return reject("past the cut-off: nothing trades until settlement");
  const quote = strikeQuote(state, strike);
  if (quote === null) return reject(noQuoteReason(state, strike));
  // The client's bound tightens the house's, its underlying's slippage limit, and never widens it: in bps of the 1 a contract pays.
  const houseBps = state.markets.get(strike.underlying)?.listed.spec.max_slippage_bps ?? 0;
  const bound = (BigInt(Math.max(0, Math.min(shape.maxSlippageBps ?? houseBps, houseBps))) * SCALE) / 10_000n;
  const buy = req.side === "buy";
  if (buy ? quote.ask > quoted + bound : quote.bid < quoted - bound) return reject("the quote moved past the bound");
  const holdings = state.binaries.holdingsOf(req.account);
  const held = holdings.get(strike.market) ?? { qty: 0n, entry: 0n };
  const booked = book(held, qty, buy, quote.bid, quote.ask, strike.book);
  if (typeof booked === "string") return reject(booked);
  if (booked.opens) {
    if (req.reduce_only === true || state.markets.get(strike.underlying)?.reduceOnly === true) return reject("only a reduction is taken");
    if (booked.paidIn > withdrawable(state, req.account)) return reject("the price is more than the account's withdrawable cash");
  }
  const capped = capRefusal(state, strike, strike.book, booked.book);
  if (capped !== null) return reject(capped);
  const cash = booked.paidOut - booked.paidIn;
  account.balance += cash;
  state.houseCash -= cash;
  strike.book = booked.book;
  if (booked.after.qty === 0n) holdings.delete(strike.market);
  else holdings.set(strike.market, booked.after);
  const orderId = state.nextOrderId++;
  return [
    { type: "order_accepted", account: req.account, client_id: req.client_id, order_id: orderId },
    { type: "binary_filled", account: req.account, market: strike.market, side: req.side, qty: fixedToWire(qty), price: fixedToWire(buy ? quote.ask : quote.bid), cash: fixedToWire(cash), held: fixedToWire(booked.after.qty), question: questionOfStrike(state, strike) },
  ];
}
