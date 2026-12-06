/**
 * Buying a bet and selling one back: the ordinary market order in the question's market, signed with the session key as every
 * order is, at the price the trader saw and under the house's own slippage limit, in whole contracts (`docs/api.md`, "Binary options").
 */

import { enclaveOf } from "../engine/attestation";
import { orderTypedData } from "../engine/eip712";
import type { EngineEvent, MarketId } from "../engine/types";
import type { BetOrder } from "../bets";
import { describeReject } from "../messages";
import { fixedToWire, type Fixed } from "../fixed";
import { notifyFor } from "./acting";
import { betsKey } from "./bets-feed";
import { sessionSigned } from "./session-signed";
import { domainOf } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/** One bet to send: the question's market, the contracts and the order that buys them or sells a holding back. */
export interface BetRequest {
  market: MarketId;
  contracts: Fixed;
  order: BetOrder;
  /** A sale back only reduces what is held, so it can never turn yes into no if the holding has changed meanwhile. */
  sellBack: boolean;
  /** What the request does, as a wallet asked to confirm it reads it (`describeBetRequest`). */
  summary: string;
}

/**
 * Sends `request` from `surface`; true when it filled. A fill is the screen's to show, in the holdings and the history; a refusal
 * says why on `surface`. The account and the questions are read again, without waiting, as the notes' requests are.
 */
export async function placeBet(store: ConsoleStore, request: BetRequest, surface: NoticeSurface): Promise<boolean> {
  const qty = fixedToWire(request.contracts);
  // No `max_slippage_bps`: a bet's price is bounded by the house's own limit, in bps of the 1 a contract pays, not the trader's setting for prices.
  const order = { client_id: store.id(), market: request.market, side: request.order.side, qty, kind: { kind: "market" as const, quoted: fixedToWire(request.order.quoted) }, reduce_only: request.sellBack };
  const out = await sessionSigned(store, surface, request.summary, (t, account) => orderTypedData(domainOf(store), { ...order, account }, t), (auth, _wallet, account) =>
    store.deps.client.placeOrder({ ...order, account, auth }), "report",
  );
  if (!out.ok) return false;
  const refused = out.result.events.find((event): event is Extract<EngineEvent, { type: "order_rejected" }> => event.type === "order_rejected");
  if (refused !== undefined) notifyFor(store, out.account, surface, describeReject(refused.reason));
  void store.refresh(true);
  store.houseStats.refresh(betsKey(enclaveOf(store.getSnapshot().attestation)));
  return refused === undefined && out.result.events.some((event) => event.type === "binary_filled");
}
