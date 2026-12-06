/** Tests for buying a bet and selling one back against a live client whose answers the test sets: the session-signed market order, at the price shown and the house's limit. */

import { describe, expect, it, vi } from "vitest";

import { orderTypedData, requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import type { EngineEvent, OrderRequest } from "../engine/types";
import { fixedFromInt, parseFixed } from "../fixed";
import { placeBet, type BetRequest } from "./bet-actions";
import { ActionClient, keyed, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { REQUEST_TTL_MS } from "./signing";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const ME = vectors.account;
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const STRIKE = 1_073_741_830;
const BUY: BetRequest = { market: STRIKE, contracts: fixedFromInt(5), order: { side: "sell", quoted: parseFixed("0.6") ?? 0n, maxSlippageBps: 25 }, sellBack: false, summary: "buy 5 No contracts at $0.400 each on whether BTC will settle at or above $99,000 at 08:00 UTC on 29 October" };
const filled: EngineEvent[] = [{ type: "order_accepted", account: ME, client_id: 1, order_id: 9 }, { type: "binary_filled", account: ME, market: STRIKE, side: "sell", qty: "5", price: "0.6", cash: "-2", held: "-5" }];

/** A logged-in store over a node that answers `events`. */
async function setup(events: EngineEvent[]) {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events });
  return kit;
}
const orders = (client: ActionClient) => client.posted.filter((p) => p.route === "order").map((p) => p.body as OrderRequest);

describe("placing a bet", () => {
  it("sends the ordinary market order in the question's market, quoting the yes price and carrying its bound, signed by the session key, says nothing of a fill and answers what the account holds after it", async () => {
    const { client, store } = await setup(filled);
    const started = store.bets.started;
    expect(await placeBet(store, BUY, "bet")).toEqual({ account: ME.toLowerCase(), market: STRIKE, held: fixedFromInt(-5), seq: 5, after: started });
    const [body, ...more] = orders(client);
    expect(more).toEqual([]);
    expect(body).toMatchObject({ market: STRIKE, side: "sell", qty: "5", reduce_only: false });
    expect(body?.kind).toEqual({ kind: "market", quoted: "0.6", max_slippage_bps: 25 });
    if (body === undefined) throw new Error("the bet was posted");
    const { account, client_id, market, side, qty, kind, reduce_only } = body;
    expect(await signerOf(orderTypedData(DOMAIN, { account, client_id, market, side, qty, kind, reduce_only }, TERMS), body.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(store.getSnapshot().notices).toEqual({});
  });

  it("reads the account again in a read numbered past the fill, the first that holds it", async () => {
    const { store } = await setup(filled);
    const fill = await placeBet(store, BUY, "bet");
    if (fill === null) throw new Error("the bet filled");
    await vi.waitFor(() => expect(store.getSnapshot().account?.readSerial).toBeGreaterThan(fill.after));
  });

  it("sends a sale back as reduce-only, so it never turns the holding into the other side", async () => {
    const { client, store } = await setup(filled);
    await placeBet(store, { ...BUY, order: { side: "buy", quoted: parseFixed("0.636") ?? 0n, maxSlippageBps: 25 }, sellBack: true }, "betHoldings");
    expect(orders(client)[0]).toMatchObject({ side: "buy", kind: { kind: "market", quoted: "0.636", max_slippage_bps: 25 }, reduce_only: true });
  });

  it("puts the engine's refusal at the control it was made from in plain words, and at no other", async () => {
    const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 1, reason: { kind: "binary_unavailable", reason: "the quote moved past the bound" } }]);
    expect(await placeBet(store, BUY, "bet")).toBeNull();
    expect(store.getSnapshot().notices.bet).toMatchObject({ tone: "error", text: "The price changed before your order reached the server, so it was not accepted. Check the new price and try again." });
    expect(store.getSnapshot().notices.betHoldings).toBeUndefined();
  });
});
