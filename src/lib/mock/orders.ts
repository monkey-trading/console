/** The signed order, cancel and eligibility actions, as the node sequences them. */

import { EngineError, type ActionResult } from "../engine/client";
import type { CancelRequest, EligibilityRequest, EngineEvent, OrderRequest, RequestAuth, Reject, RestingOrder } from "../engine/types";
import { absFixed, fixedFromInt, fixedFromWire, minFixed, parseFixed, type Fixed } from "../fixed";
import { growthOf, notionalOf } from "../pricing";
import { binaryOrderEvents } from "./binary-orders";
import { checkFilled } from "./closeout";
import { addRefusal, heldOrder, knockOutSpec, levelRefusal, orderRefusal, traderEvent } from "./knock-out";
import { fillEvents, fillOrder, liveQuote } from "./execute";
import { slotRefusal, type FillCause } from "./level-state";
import { attachLevels, checkAttachedLevels, closingPrice, checkNamedLevels, marketOrderLevels, namedLevels } from "./levels";
import type { AccountState, MockState } from "./state";

/** The largest quantity or price the engine accepts as input. */
export const MAX_INPUT = fixedFromInt(1_000_000_000);

/**
 * Refuses a caller from a region the node does not serve, as its real-peer screening does.
 * Error cases:
 * - the caller is in the United States or a sanctioned jurisdiction (403)
 */
export function checkAccess(state: MockState): void {
  if (state.region === "united_states") throw new EngineError(403, "not available to persons in the United States", { kind: "access", reason: "united_states" });
  if (state.region === "sanctioned_jurisdiction") {
    throw new EngineError(403, "not available in sanctioned jurisdictions", { kind: "access", reason: "sanctioned_jurisdiction" });
  }
}

/**
 * Checks a request's signature fields and consumes its nonce.
 * Error cases:
 * - no signature (401), an unsigned-looking signature (401), an expired request (400), or a nonce other than the next (409)
 */
export function checkAuth(state: MockState, account: AccountState, auth: RequestAuth | undefined): void {
  if (!auth) throw new EngineError(401, "missing signature", { kind: "missing_signature" });
  if (!/^0x[0-9a-f]{130}$/i.test(auth.signature)) throw new EngineError(401, "invalid signature", { kind: "invalid_signature" });
  if (auth.expires_at <= state.now) throw new EngineError(400, "request expired");
  if (auth.nonce !== account.nextNonce) throw new EngineError(409, "invalid nonce", { kind: "invalid_nonce", expected: account.nextNonce });
  account.nextNonce += 1;
}

/** Which signer a request carries: the account key itself, or one of its registered session keys. */
export type RequestSigner = { kind: "account" } | { kind: "session"; address: string };

/**
 * Names a request's signer and spends its nonce, mirroring the engine's V41 authorization (the
 * mock checks no signature, so it names the signer the flow presents: the account's own sequence
 * first, then the registered key whose sequence the nonce matches — the console asks each
 * signer's next nonce before signing).
 * Error cases:
 * - a never-credited account (403): a declaration and its session key come before a deposit, and nothing else does (monkey-trading/engine#470)
 * - no signature (401), an unsigned-looking signature (401), or an expired request (400)
 * - a nonce no sequence matches (409), a revoked key (401 "session key revoked"), an expired key (401 "session key expired")
 */
export function identifySigner(state: MockState, accountAddress: string, account: AccountState, auth: RequestAuth | undefined): RequestSigner {
  if (!state.credited.has(accountAddress.toLowerCase())) throw new EngineError(403, "account has never been credited");
  if (!auth) throw new EngineError(401, "missing signature", { kind: "missing_signature" });
  if (!/^0x[0-9a-f]{130}$/i.test(auth.signature)) throw new EngineError(401, "invalid signature", { kind: "invalid_signature" });
  if (auth.expires_at <= state.now) throw new EngineError(400, "request expired");
  if (auth.nonce === account.nextNonce) {
    account.nextNonce += 1;
    return { kind: "account" };
  }
  const keys = state.sessionKeys.get(accountAddress.toLowerCase());
  const found = keys === undefined ? undefined : [...keys.keys()].find((address) => state.sessionKeyNonces.get(address) === auth.nonce);
  const key = found === undefined ? undefined : keys?.get(found);
  if (found === undefined || key === undefined) throw new EngineError(409, "invalid nonce", { kind: "invalid_nonce", expected: account.nextNonce });
  // The nonce is spent whatever refuses next, as the engine's `authorise_signer` spends it.
  state.sessionKeyNonces.set(found, auth.nonce + 1);
  if (key.revoked) throw new EngineError(401, "session key revoked", { kind: "invalid_signature" });
  if (state.now > key.expiresAt) throw new EngineError(401, "session key expired", { kind: "invalid_signature" });
  return { kind: "session", address: found };
}

function rejected(req: OrderRequest, reason: Reject): EngineEvent[] {
  return [{ type: "order_rejected", account: req.account, client_id: req.client_id, reason }];
}

/** Sequences an order: a market order fills now or is refused; a limit or stop order rests. */
export function placeOrder(state: MockState, req: OrderRequest): ActionResult {
  checkAccess(state);
  const account = state.account(req.account);
  if (account.eligibility === null) throw new EngineError(403, "eligibility attestation required", { kind: "access", reason: "eligibility_required" });
  identifySigner(state, req.account, account, req.auth);
  const strike = state.binaries.strikes.get(req.market);
  const events = strike !== undefined ? binaryOrderEvents(state, req, account, strike) : knockOutSpec(state, req.market) === undefined ? orderEvents(state, req, account) : knockOutEvents(state, req, account);
  events.push(...checkFilled(state, req.account, events));
  return { seq: state.emit({ type: "place_order" }, events).seq, events };
}

/** A trader's order in a knock-out market: refused by the knock-out's own rules, else run as the order the engine holds it as, its fills shown as the trader made them. */
function knockOutEvents(state: MockState, req: OrderRequest, account: AccountState): EngineEvent[] {
  const held = account.positions.get(req.market)?.qty ?? 0n;
  const reject = (reason: Reject): EngineEvent[] => [{ type: "order_rejected", account: req.account, client_id: req.client_id, reason }];
  const refused = orderRefusal(state, req, held);
  if (refused !== null) return reject(refused);
  const level = req.stop_loss === undefined ? null : parseFixed(req.stop_loss);
  const heldLevel = account.levels.get(req.market)?.stopLoss ?? null;
  if (req.side === "buy" && held !== 0n && level !== heldLevel) return reject({ kind: "knock_out_unavailable", reason: "an add names the level the position holds" });
  const price = state.markets.get(req.market)?.mid;
  if (req.side === "buy" && level !== null && price !== undefined) {
    // An add is checked once the market can price the order, after which the engine's other refusals have been met; it measures its upper bounds from the position the add leaves.
    const runtime = state.markets.get(req.market);
    const added = parseFixed(req.qty) ?? 0n;
    const closing = held === 0n || runtime === undefined || !runtime.open || runtime.halted ? null : closingPrice(state, req.account, req.market, held + (knockOutSpec(state, req.market)?.direction === "bull" ? added : -added));
    const refused = held === 0n ? levelRefusal(state, account, req.market, level, price) : closing === null ? null : addRefusal(state, account, req.market, level, price, closing);
    if (refused !== null) return reject(refused);
  }
  return orderEvents(state, heldOrder(state, req), account).map((event) => traderEvent(state, event));
}

/**
 * The engine's `validate_order` checks of a limit or stop order that need no other order: its trigger price, the levels it names, and, when it
 * grows the position, its value at the trigger price. The working order slots are the caller's, as a pair needs two.
 */
export function restingRefusal(state: MockState, req: OrderRequest, account: AccountState, qty: Fixed): Reject | null {
  const runtime = state.markets.get(req.market);
  if (req.kind.kind === "market" || runtime === undefined) return null;
  const price = parseFixed(req.kind.price);
  if (price === null || price <= 0n || price > MAX_INPUT) return { kind: "invalid_order", reason: "trigger price" };
  const refused = checkNamedLevels(state, req, price);
  if (refused !== null) return refused;
  const growsHere = growthOf(account.positions.get(req.market)?.qty ?? 0n, req.side === "buy" ? qty : -qty).grows;
  if (growsHere && notionalOf(qty, price) < fixedFromWire(runtime.listed.spec.min_order_notional)) {
    return { kind: "invalid_order", reason: `below the minimum order of ${runtime.listed.spec.min_order_notional} USD at the trigger price` };
  }
  return null;
}

/** An order's events; `cause` is what its fill is booked as, which names why closing the whole position removes its levels. */
export function orderEvents(state: MockState, req: OrderRequest, account: AccountState, cause: FillCause = "order"): EngineEvent[] {
  const qty = parseFixed(req.qty);
  if (qty === null || qty <= 0n || qty > MAX_INPUT) return rejected(req, { kind: "invalid_amount" });
  const runtime = state.markets.get(req.market);
  if (!runtime) return rejected(req, { kind: "unknown_market" });
  const orderId = state.nextOrderId++;
  const accepted: EngineEvent = { type: "order_accepted", account: req.account, client_id: req.client_id, order_id: orderId };
  if (req.kind.kind === "market") {
    const quoted = parseFixed(req.kind.quoted);
    if (quoted === null || quoted <= 0n || quoted > MAX_INPUT) return rejected(req, { kind: "invalid_order", reason: "price out of range" });
    const refused = checkNamedLevels(state, req, null);
    if (refused !== null) return rejected(req, refused);
    // From V79 the levels the order names are checked against its priced fill, and the position it leaves on its side takes them.
    const named = namedLevels(req);
    const outcome = fillOrder(state, {
      address: req.account, market: req.market, side: req.side, qty, reduceOnly: req.reduce_only ?? false, orderId, cause, closeChecked: cause !== "close_all",
      slippage: { quoted, maxBps: req.kind.max_slippage_bps ?? runtime.listed.spec.max_slippage_bps },
      ...(named.kind === "levels" && (named.levels.stopLoss !== null || named.levels.trailBps !== null) ? { namedStop: { guaranteed: named.levels.guaranteed ? named.levels.stopLoss : null } } : {}),
      ...(named.kind === "levels" ? { check: marketOrderLevels(state, req.account, account, { market: req.market, side: req.side, qty }, named.levels) } : {}),
    });
    if (!outcome.ok) return rejected(req, outcome.reject);
    return [accepted, ...fillEvents(outcome), ...(named.kind === "levels" ? [attachLevels(state, account, req.account, req.market, req.side, named.levels)] : [])];
  }
  const refused = restingRefusal(state, req, account, qty);
  if (refused !== null) return rejected(req, refused);
  // From V66 the account's tier names how many orders it rests, in place of the parameters' cap; from V79 each market holding levels takes one.
  const slot = slotRefusal(state, account);
  if (slot !== null) return rejected(req, slot);
  // A resting order is admitted while its market is closed; it cannot trigger until the market trades. Its levels wait with it.
  const levels = { ...(req.take_profit === undefined ? {} : { take_profit: req.take_profit }), ...(req.stop_loss === undefined ? {} : { stop_loss: req.stop_loss }), ...(req.trail_bps === undefined ? {} : { trail_bps: req.trail_bps }) };
  account.orders.set(orderId, { order_id: orderId, client_id: req.client_id, market: req.market, side: req.side, qty: req.qty, kind: req.kind, reduce_only: req.reduce_only ?? false, ...levels });
  // A newly accepted order that is already executable fills at once, as the engine checks it on insertion.
  return [accepted, ...triggerResting(state, req.account, orderId)];
}

/** Sequences the cancel of a resting order. */
export function cancelOrder(state: MockState, req: CancelRequest): ActionResult {
  // The engine authenticates a cancel but does not screen the caller's region, so neither does the mock.
  const account = state.account(req.account);
  identifySigner(state, req.account, account, req.auth);
  const events: EngineEvent[] = [];
  const order = account.orders.get(req.order_id);
  if (order !== undefined) {
    account.orders.delete(req.order_id);
    events.push({ type: "order_cancelled", account: req.account, order_id: req.order_id, reason: "client" }, ...cancelLinked(account, req.account, order));
  } else events.push({ type: "order_rejected", account: req.account, client_id: 0, reason: { kind: "unknown_order" } });
  return { seq: state.emit({ type: "cancel_order" }, events).seq, events };
}

/** Records the account's eligibility declaration; the first one stands. */
export function attestEligibility(state: MockState, req: EligibilityRequest): ActionResult {
  checkAccess(state);
  const account = state.account(req.account);
  checkAuth(state, account, req.auth);
  if (account.eligibility !== null) throw new EngineError(409, "eligibility already attested", { kind: "access", reason: "already_attested" });
  account.eligibility = req.class;
  const events: EngineEvent[] = [{ type: "eligibility_attested", account: req.account, class: req.class }];
  return { seq: state.emit({ type: "attest_eligibility" }, events).seq, events };
}

/**
 * Fires every resting order of an open market whose trigger has been reached (of one account, or of
 * all; or only the one just inserted). A limit order waits for the quote it would fill at to reach its price; a stop waits for the
 * index itself to trade through its price, so a widening spread alone never triggers it.
 */
export function triggerResting(state: MockState, only?: string, orderId?: number): EngineEvent[] {
  const events: EngineEvent[] = [];
  const queued: { address: string; account: AccountState; order: RestingOrder }[] = [];
  for (const [address, account] of state.accounts) {
    if (only !== undefined && address !== only.toLowerCase()) continue;
    for (const order of account.orders.values()) if (orderId === undefined || order.order_id === orderId) queued.push({ address, account, order });
  }
  // The engine works through triggered orders by global order id, oldest first, whoever placed them.
  queued.sort((a, b) => a.order.order_id - b.order.order_id);
  for (const { address, account, order } of queued) {
    // A leg its partner's fill or cancellation has taken off the book is no longer there to trigger.
    if (account.orders.get(order.order_id) !== order) continue;
    const runtime = state.markets.get(order.market);
    const qty = parseFixed(order.qty);
    const level = order.kind.kind === "market" ? null : parseFixed(order.kind.price);
    if (!runtime || !runtime.open || runtime.halted || qty === null || level === null) continue;
    // A reduce-only order prices as the fill clamps it, to what it can reduce, so an oversized one is a close, never a reversal.
    const held = account.positions.get(order.market)?.qty ?? 0n;
    const reducible = (order.side === "buy") === (held < 0n) ? absFixed(held) : 0n;
    const quote = liveQuote(state, address, order.market, order.side, order.reduce_only && qty > reducible && reducible > 0n ? reducible : qty);
    if (!quote) continue;
    const buy = order.side === "buy";
    const limit = order.kind.kind === "limit" ? level : null;
    // A limit waits for its price to reach it, or, for a reversal the close-spread ceiling refuses, for the index to, as the
    // engine's limits trigger (`trigger_order`); a stop waits for the index to trade through its price.
    const refused = quote.kind === "refused" && quote.reject.kind === "close_spread_ceiling";
    const limitHit = limit === null ? false : refused ? (buy ? runtime.mid <= limit : runtime.mid >= limit) : quote.kind === "priced" && (buy ? quote.price <= limit : quote.price >= limit);
    const hit = limit !== null ? limitHit : buy ? runtime.mid >= level : runtime.mid <= level;
    if (!hit) continue;
    account.orders.delete(order.order_id);
    // A stop the order names replaces the guarantee the position holds, which the fill's reserve and caps leave out (`named_stop`).
    const namesStop = order.stop_loss !== undefined || order.trail_bps !== undefined;
    const outcome = fillOrder(state, { address, market: order.market, side: order.side, qty, reduceOnly: order.reduce_only, orderId: order.order_id, ...(namesStop ? { namedStop: { guaranteed: null } } : {}) });
    if (outcome.ok) events.push(...fillEvents(outcome), ...cancelLinked(account, address, order), ...attachOrderLevels(state, address, account, order));
    else if (outcome.reject.kind === "close_spread_ceiling") events.push(...fillClosingSlice(state, address, order, qty, limit));
    else events.push({ type: "order_cancelled", account: address, order_id: order.order_id, reason: "unfillable" }, ...cancelLinked(account, address, order));
  }
  return events;
}

/**
 * A triggered reversal the close-spread ceiling refuses fills its closing slice, a pure close, within a
 * limit's price, and the order cancels, as the engine's `fill_closing_slice` does: a triggered order has
 * no client at hand to send the reduce-only close the refusal asks for.
 */
function fillClosingSlice(state: MockState, address: string, order: RestingOrder, qty: Fixed, limit: Fixed | null): EngineEvent[] {
  const held = state.account(address).positions.get(order.market)?.qty ?? 0n;
  const closing = minFixed(absFixed(held), qty);
  const events: EngineEvent[] = [];
  const quote = closing > 0n ? liveQuote(state, address, order.market, order.side, closing) : null;
  const within = quote !== null && quote.kind === "priced" && (limit === null || (order.side === "buy" ? quote.price <= limit : quote.price >= limit));
  if (within) {
    const outcome = fillOrder(state, { address, market: order.market, side: order.side, qty: closing, reduceOnly: true, orderId: order.order_id });
    // The closing slice leaves no position on the order's side for its levels.
    if (outcome.ok) events.push(...fillEvents(outcome), ...attachOrderLevels(state, address, state.account(address), order));
  }
  events.push({ type: "order_cancelled", account: address, order_id: order.order_id, reason: "unfillable" }, ...cancelLinked(state.account(address), address, order));
  return events;
}

/** From V99, the cancel of `removed`'s partner, if it still rests, as `linked`: a pair stands or falls together (`cancel_linked`). */
export function cancelLinked(account: AccountState, address: string, removed: RestingOrder): EngineEvent[] {
  if (removed.link === undefined || !account.orders.delete(removed.link)) return [];
  return [{ type: "order_cancelled", account: address, order_id: removed.link, reason: "linked" }];
}

/** From V79, the position a working order's fill left on its side takes the order's levels, which fire at once if its closing price already reaches one. */
function attachOrderLevels(state: MockState, address: string, account: AccountState, order: RestingOrder): EngineEvent[] {
  const named = namedLevels(order);
  if (named.kind !== "levels") return [];
  const attached = attachLevels(state, account, address, order.market, order.side, named.levels);
  return account.levels.has(order.market) ? [attached, ...checkAttachedLevels(state, address, account, order.market)] : [attached];
}
