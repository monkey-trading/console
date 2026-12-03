/** Places a pair of linked orders (from V99): one wallet-or-session signature and one request, never a loop over the single order. */

import { ocoTypedData } from "../engine/eip712";
import type { OcoLeg } from "../engine/types";
import { fixedToWire, formatFixedPlaces, type Fixed } from "../fixed";
import type { PairOrder } from "../pair";
import { describePairReject } from "../pair-reject";
import { sessionSigned } from "./session-signed";
import { domainOf } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

export interface PairParams {
  market: number;
  /** Both orders take this size. */
  qty: Fixed;
  /** In the order they rest and are checked against the price. */
  orders: [PairOrder, PairOrder];
}

/**
 * Places the pair on one request. True when it was accepted, whether or not an order of it filled at once; false when it was refused or
 * never reached the node, and a refusal says why on `surface`, the control that placed it. A copy that ran first may have rested, so a
 * stale nonce is reported, not signed again.
 */
export async function placePair(store: ConsoleStore, params: PairParams, surface: NoticeSurface = "ticket"): Promise<boolean> {
  const market = store.getSnapshot().markets.find((m) => m.id === params.market);
  if (!market || params.qty <= 0n) return false;
  const qty = fixedToWire(params.qty);
  const [first, second] = params.orders;
  const wire = (order: PairOrder): OcoLeg => ({ client_id: store.id(), market: market.id, side: order.side, qty, kind: { kind: order.kind, price: fixedToWire(order.price) }, reduce_only: order.reduceOnly });
  const legs: [OcoLeg, OcoLeg] = [wire(first), wire(second)];
  const describe = (order: PairOrder) => `${order.side === "buy" ? "buy" : "sell"} ${order.kind} order at ${formatFixedPlaces(order.price, market.places)}`;
  const summary = `place two orders in ${market.symbol} for ${qty} contracts each, a ${describe(first)} and a ${describe(second)}, of which one cancels the other`;
  const out = await sessionSigned(store, surface, summary, (t, account) => ocoTypedData(domainOf(store), { account, legs }, t), (auth, wallet) =>
    store.deps.client.placeOco({ account: wallet.address, legs, auth }), "report",
  );
  if (!out.ok) return false;
  const rejected = out.result.events.find((e) => e.type === "order_rejected");
  const refusal = rejected?.type === "order_rejected" ? rejected : null;
  if (refusal !== null) {
    // A pair short of places is refused on its second leg whichever leg the check meets, so only another refusal names the order it refuses.
    const at = legs.findIndex((leg) => leg.client_id === refusal.client_id);
    const named = params.orders[at];
    const slots = refusal.reason.kind === "tier_order_limit" || refusal.reason.kind === "too_many_orders";
    store.notify(surface, named === undefined || slots ? describePairReject(refusal.reason) : `The ${named.name.toLowerCase()} order was not accepted. ${describePairReject(refusal.reason)}`);
  }
  await store.refresh(true);
  return refusal === null;
}
