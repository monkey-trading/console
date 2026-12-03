/** Places a basket order (from V101): one wallet-or-session signature and one request, never a loop over single orders. */

import { multiTypedData } from "../engine/eip712";
import type { MultiLeg } from "../engine/multi-types";
import type { MarketId } from "../engine/types";
import { BASKET_SLIPPAGE_BPS, type BasketLeg } from "../basket";
import { describeBasketRefusal, describeFilled, describeLegs } from "../basket-words";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { closeProblem, type ClosingLeg } from "../basket-history";
import { actingAddress } from "../sub-accounts";
import { notifyFor } from "./acting";
import { sessionSigned } from "./session-signed";
import { domainOf, notBusy } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/** A leg with the price the trader was shown for it, which the order is bound to within the slippage bound. */
export interface QuotedLeg extends BasketLeg {
  quoted: Fixed;
}

/**
 * Places the legs on one request. True when every leg filled; false when the order was refused, in which case nothing traded and the
 * notice says which leg and why, or when it never reached the node. A stale nonce is reported, not signed again: a copy may have run.
 */
export async function placeBasket(store: ConsoleStore, legs: readonly QuotedLeg[], reduceOnly = false, surface: NoticeSurface = "basket", forAccount?: string): Promise<boolean> {
  // An order priced for one account is never signed for another the terminal has since moved to.
  if (forAccount !== undefined && actingAddress(store.getSnapshot()) !== forAccount) return false;
  const listed = store.getSnapshot().markets;
  const symbolOf = (market: MarketId) => listed.find((m) => m.id === market)?.symbol ?? `market ${market}`;
  const wire: MultiLeg[] = legs.map((leg) => ({ market: leg.market, side: leg.side, qty: fixedToWire(leg.qty), quoted: fixedToWire(leg.quoted) }));
  const summary = `${describeLegs(wire, symbolOf)} in one order, all or nothing, with a maximum slippage of ${BASKET_SLIPPAGE_BPS} bps on each`;
  const request = { legs: wire, max_slippage_bps: BASKET_SLIPPAGE_BPS, ...(reduceOnly ? { reduce_only: true } : {}) };
  const out = await sessionSigned(store, surface, summary, (t, account) => multiTypedData(domainOf(store), { account, ...request }, t), (auth, _wallet, account) =>
    store.deps.client.placeMulti({ account, ...request, auth }), "report",
  );
  if (!out.ok) return false;
  const rejected = out.result.events.find((event) => event.type === "multi_order_rejected");
  const refusal = rejected?.type === "multi_order_rejected" ? rejected : null;
  const text = refusal === null ? describeFilled(out.result.events, symbolOf) : describeBasketRefusal(refusal, legs, symbolOf);
  if (text !== null) notifyFor(store, out.account, surface, text, refusal === null ? "info" : "error");
  await store.refresh(true);
  return refusal === null;
}

/**
 * Closes the legs of a basket order that filled with one order of its own: every leg reduce-only, so each takes at most what is still held.
 * The legs are priced by the server's preview first; a leg it would refuse, such as one with nothing left to close, is named and nothing is sent.
 */
export async function closeBasket(store: ConsoleStore, closing: readonly ClosingLeg[]): Promise<void> {
  const wallet = store.liveWallet;
  const account = actingAddress(store.getSnapshot());
  if (wallet === null || account === null || store.getSnapshot().busy) return;
  const listed = store.getSnapshot().markets;
  const symbolOf = (market: MarketId) => listed.find((m) => m.id === market)?.symbol ?? `market ${market}`;
  const legs = closing.map((leg) => ({ market: leg.market, side: leg.side, qty: leg.qty }));
  // Checked again here, against the positions as they are now, whatever the list on screen last showed.
  const largerNow = () => closeProblem(closing, new Map((store.getSnapshot().account?.positions ?? []).map((p) => [p.market, p.qty] as const)));
  const larger = largerNow();
  if (larger !== null) return store.notify("basket", larger);
  // Held from the first press, through pricing and sending, so a second press cannot start a second order.
  store.patch({ busy: true });
  store.clearNotice("basket");
  try {
    let preview;
    try {
      preview = await store.deps.client.previewMulti({ account, legs, reduceOnly: true });
    } catch {
      notifyFor(store, account, "basket", "These positions could not be priced just now, so nothing was sent. Please try again in a moment.");
      return;
    }
    if (store.liveWallet !== wallet || actingAddress(store.getSnapshot()) !== account) return;
    // The positions may have changed while the legs were priced, a split among the ways.
    const grown = largerNow();
    if (grown !== null) {
      store.notify("basket", grown);
      return;
    }
    if (preview.refused !== null) {
      store.notify("basket", describeBasketRefusal(preview.refused, legs, symbolOf, true));
      return;
    }
    const priced = preview.legs.map((leg, index) => ({ market: leg.market, side: leg.side, qty: fixedFromWire(legs[index]?.qty ?? "0"), quoted: fixedFromWire(leg.fill.price) }));
    await placeBasket(store, priced, true, "basket", account);
  } finally {
    notBusy(store, wallet);
  }
}
