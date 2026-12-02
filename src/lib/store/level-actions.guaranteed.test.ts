/** Tests for setting a guaranteed stop: the request and the order sign the flag, and the node's refusals are worded at the control. */

import { describe, expect, it } from "vitest";

import { orderTypedData, positionLevelsTypedData, requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import type { EngineEvent, OrderRequest, PositionLevelsRequest } from "../engine/types";
import { fixedFromInt } from "../fixed";
import type { Levels } from "../levels";
import { placeOrder } from "./actions";
import { setPositionLevels } from "./level-actions";
import { ActionClient, keyed, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { REQUEST_TTL_MS } from "./signing";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const ME = vectors.account;
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const STOP: Levels = { takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true };

async function setup(events: EngineEvent[]) {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events });
  return kit;
}
const posted = (client: ActionClient, route: string) => client.posted.filter((p) => p.route === route).map((p) => p.body);

describe("setting a guaranteed stop on a position", () => {
  it("sends the flag with the stop loss, signed over SetPositionLevelsGuaranteed by the session key, and states it in the prompt", async () => {
    const { client, store } = await setup([{ type: "position_levels_set", account: ME, market: 1, stop_loss: "98000", guaranteed_stop: true }]);
    expect(await setPositionLevels(store, 1, STOP)).toBe(true);
    const [body] = posted(client, "levels") as PositionLevelsRequest[];
    expect(body).toMatchObject({ account: ME, market: 1, stop_loss: "98000", guaranteed_stop: true });
    const typed = positionLevelsTypedData(DOMAIN, { account: ME, market: 1, stop_loss: "98000", guaranteed_stop: true }, TERMS);
    expect(typed.primaryType).toBe("SetPositionLevelsGuaranteed");
    expect(await signerOf(typed, body?.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
  });

  it("sends none for an ordinary stop loss, which signs the earlier struct", async () => {
    const { client, store } = await setup([{ type: "position_levels_set", account: ME, market: 1, stop_loss: "98000" }]);
    expect(await setPositionLevels(store, 1, { ...STOP, guaranteed: false })).toBe(true);
    const [body] = posted(client, "levels") as PositionLevelsRequest[];
    expect(body).not.toHaveProperty("guaranteed_stop");
    expect(positionLevelsTypedData(DOMAIN, { account: ME, market: 1, stop_loss: "98000" }, TERMS).primaryType).toBe("SetPositionLevels");
  });

  it("shows the node's refusals under the stop's field, worded in plain terms", async () => {
    const refusal = async (reason: Extract<EngineEvent, { type: "order_rejected" }>["reason"]) => {
      const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 0, reason }]);
      expect(await setPositionLevels(store, 1, STOP)).toBe(false);
      return store.getSnapshot().notices.levels;
    };
    expect(await refusal({ kind: "guaranteed_stop_too_close", level: "98000", min_distance_bps: 100, reference: "99980" })).toMatchObject({ tone: "error", field: "stop_loss", text: expect.stringContaining("The guaranteed stop at 98,000 was not accepted.") });
    expect(await refusal({ kind: "insufficient_margin", required: "10372.38", equity: "2429.11" })).toMatchObject({ text: "Insufficient margin. With the premium of this guaranteed stop held back, your account requires $10,372.38 of margin, and your equity is $2,429.11." });
    expect(await refusal({ kind: "guaranteed_stop_cap", scope: "market" })).toMatchObject({ tone: "error", text: expect.stringContaining("limit it sets on guaranteed stops in this market") });
    expect(await refusal({ kind: "guaranteed_stop_unavailable", reason: "the market offers no guaranteed stops" })).toMatchObject({ text: "This market does not offer guaranteed stops." });
  });
});

describe("an order naming a guaranteed stop", () => {
  it("sends the flag, signed over OrderWithGuaranteedStop", async () => {
    const { client, store } = await setup([{ type: "order_accepted", account: ME, client_id: 1, order_id: 9 }]);
    await placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 25 }, reduceOnly: false, levels: STOP });
    const [body] = posted(client, "order") as OrderRequest[];
    expect(body).toMatchObject({ stop_loss: "98000", guaranteed_stop: true });
    if (body?.auth === undefined) throw new Error("the order was not signed");
    const { auth, ...order } = body;
    const typed = orderTypedData(DOMAIN, order, { nonce: auth.nonce, expiresAt: auth.expires_at });
    expect(typed.primaryType).toBe("OrderWithGuaranteedStop");
    expect(await signerOf(typed, auth.signature)).toBe(store.sessionKey?.address.toLowerCase());
  });

  it("words a margin refusal of an order holding the premium back as including it", async () => {
    const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 1, reason: { kind: "insufficient_margin", required: "10372.38", equity: "2429.11" } }]);
    expect(await placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 25 }, reduceOnly: false, levels: STOP })).toBe(false);
    expect(store.getSnapshot().notices.ticket?.text).toBe("Insufficient margin. This order requires $10,372.38 of margin, including the premium held back for its guaranteed stop, and your equity is $2,429.11.");
  });

  it("shows a refusal for a stop too close at the ticket, in plain words", async () => {
    const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 1, reason: { kind: "guaranteed_stop_too_close", level: "98000", min_distance_bps: 100, reference: "99980" } }]);
    expect(await placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 25 }, reduceOnly: false, levels: STOP })).toBe(false);
    expect(store.getSnapshot().notices.ticket?.text).toMatch(/^The guaranteed stop at 98,000 was not accepted\./);
  });
});
