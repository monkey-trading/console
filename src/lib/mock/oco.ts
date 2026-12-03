/**
 * The mock's one-cancels-other pairs, as the engine's V99 rests them (`crates/core/src/execution/oco.rs`): two limit or stop orders in one
 * market on one signature and one nonce, of which both rest or neither does. Each leg stores the other's order id as its `link`, and a fill,
 * a cancel, an unfillable trigger or any other way a leg leaves the book takes its partner with it as `linked` (`cancelLinked`, `triggerResting`).
 */

import { EngineError, type ActionResult } from "../engine/client";
import type { EngineEvent, OcoRequest, Reject } from "../engine/types";
import { parseFixed } from "../fixed";
import { checkFilled } from "./closeout";
import { slotRefusal } from "./level-state";
import { checkAccess, identifySigner, MAX_INPUT, restingRefusal, triggerResting } from "./orders";
import type { AccountState, MockState } from "./state";

/** Sequences a pair: both legs rest, then each is checked against the live price in leg order, so a leg the price has reached fills at once and cancels the other. */
export function placeOco(state: MockState, req: OcoRequest): ActionResult {
  checkAccess(state);
  const account = state.account(req.account);
  if (account.eligibility === null) throw new EngineError(403, "eligibility attestation required", { kind: "access", reason: "eligibility_required" });
  identifySigner(state, req.account, account, req.auth);
  const events = pairEvents(state, req, account);
  events.push(...checkFilled(state, req.account, events));
  return { seq: state.emit({ type: "access_place_oco" }, events).seq, events };
}

/** The refusal of a pair, if any, and the `client_id` of the leg it names: the second leg for a pair short of working order places, whichever leg meets the check. */
function pairRefusal(state: MockState, req: OcoRequest, account: AccountState): { clientId: number; reason: Reject } | null {
  const [first, second] = req.legs;
  const invalid = (clientId: number, reason: string) => ({ clientId, reason: { kind: "invalid_order", reason } as const });
  for (const leg of req.legs) if (leg.kind.kind !== "limit" && leg.kind.kind !== "stop") return invalid(leg.client_id, "a pair rests limit and stop orders");
  if (first.market !== second.market) return invalid(second.client_id, "the legs of a pair name one market");
  for (const leg of req.legs) {
    const qty = parseFixed(leg.qty);
    if (qty === null || qty <= 0n || qty > MAX_INPUT) return { clientId: leg.client_id, reason: { kind: "invalid_amount" } };
    if (!state.markets.has(leg.market)) return { clientId: leg.client_id, reason: { kind: "unknown_market" } };
    const order = { account: req.account, client_id: leg.client_id, market: leg.market, side: leg.side, qty: leg.qty, kind: leg.kind, reduce_only: leg.reduce_only ?? false };
    const refused = restingRefusal(state, order, account, qty);
    if (refused !== null) return { clientId: leg.client_id, reason: refused };
    // A leg's own check for a place of its own, which fails first for an account at its limit.
    const full = slotRefusal(state, account);
    if (full !== null) return { clientId: second.client_id, reason: full };
  }
  const short = slotRefusal(state, account, 2);
  return short === null ? null : { clientId: second.client_id, reason: short };
}

function pairEvents(state: MockState, req: OcoRequest, account: AccountState): EngineEvent[] {
  const refused = pairRefusal(state, req, account);
  if (refused !== null) return [{ type: "order_rejected", account: req.account, client_id: refused.clientId, reason: refused.reason }];
  const ids: [number, number] = [state.nextOrderId++, state.nextOrderId++];
  const events: EngineEvent[] = [];
  req.legs.forEach((leg, n) => {
    const id = n === 0 ? ids[0] : ids[1];
    const link = n === 0 ? ids[1] : ids[0];
    account.orders.set(id, { order_id: id, client_id: leg.client_id, market: leg.market, side: leg.side, qty: leg.qty, kind: leg.kind, reduce_only: leg.reduce_only ?? false, link });
    events.push({ type: "order_accepted", account: req.account, client_id: leg.client_id, order_id: id });
  });
  // Both rest before either is checked, so a fill finds its partner to cancel.
  for (const id of ids) events.push(...triggerResting(state, req.account, id));
  return events;
}
