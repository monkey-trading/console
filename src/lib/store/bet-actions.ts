/**
 * Buying a bet and selling one back: the ordinary market order in the question's market, signed with the session key as every
 * order is, at the price the trader saw and bounded by the underlying's slippage limit, in whole contracts (`docs/api.md`, "Binary options").
 */

import { enclaveOf } from "../engine/attestation";
import { orderTypedData } from "../engine/eip712";
import type { EngineEvent, MarketId } from "../engine/types";
import type { BetOrder } from "../bets";
import type { PendingFill } from "../bet-ticket";
import { describeReject } from "../messages";
import { fixedFromWire, fixedToWire, type Fixed } from "../fixed";
import { notifyFor } from "./acting";
import { betHistoryKey, betsKey } from "./bets-feed";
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
 * Sends `request` from `surface`; its fill, with what the account holds after it, yes positive and no negative, or null when it did not
 * fill. A fill is the screen's to show, in the holdings and the history; a refusal says why on `surface`. The fill, or an order that may
 * have run with no answer, is recorded in the store (`BetReads.record`) until a read started after it is on screen. The account, the
 * questions and the bets' history are read again, without waiting, as the notes' requests are, and the account read that starts here is
 * numbered past the fill.
 */
export async function placeBet(store: ConsoleStore, request: BetRequest, surface: NoticeSurface): Promise<PendingFill | null> {
  const qty = fixedToWire(request.contracts);
  // The order carries its bound, which the engine tightens to the market's own and never widens, so the most the ticket says it can cost holds.
  const order = { client_id: store.id(), market: request.market, side: request.order.side, qty, kind: { kind: "market" as const, quoted: fixedToWire(request.order.quoted), max_slippage_bps: request.order.maxSlippageBps }, reduce_only: request.sellBack };
  const out = await sessionSigned(store, surface, request.summary, (t, account) => orderTypedData(domainOf(store), { ...order, account }, t), (auth, _wallet, account) =>
    store.deps.client.placeOrder({ ...order, account, auth }), "report",
  );
  if (!out.ok) {
    // An order that may have run holds its question until a read started after the attempt shows the account; that read is asked for here.
    if (out.mayHaveRun !== undefined) {
      store.bets.record({ account: out.mayHaveRun.account.toLowerCase(), market: request.market, held: null, seq: null, after: store.bets.started });
      void store.refresh(true);
    }
    return null;
  }
  const refused = out.result.events.find((event): event is Extract<EngineEvent, { type: "order_rejected" }> => event.type === "order_rejected");
  if (refused !== undefined) notifyFor(store, out.account, surface, describeReject(refused.reason));
  const filled = out.result.events.find((event): event is Extract<EngineEvent, { type: "binary_filled" }> => event.type === "binary_filled");
  // Numbered at the reply, before the read below starts: every read started from here on holds the fill.
  const fill = refused !== undefined || filled === undefined ? null : { account: out.account.toLowerCase(), market: request.market, held: fixedFromWire(filled.held), seq: out.result.seq, after: store.bets.started };
  if (fill !== null) store.bets.record(fill);
  void store.refresh(true);
  store.houseStats.refresh(betsKey(enclaveOf(store.getSnapshot().attestation)));
  store.houseStats.refresh(betHistoryKey(out.account));
  return fill;
}
