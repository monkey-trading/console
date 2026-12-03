/** Tests for placing a pair of linked orders against a live client whose answers the test sets: session-signed, one request, one signature. */

import { describe, expect, it } from "vitest";

import { ocoTypedData, requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import type { EngineEvent, OcoRequest } from "../engine/types";
import { fixedFromInt, parseFixed } from "../fixed";
import type { PairOrder } from "../pair";
import { placePair } from "./pair-actions";
import { ActionClient, keyed, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { REQUEST_TTL_MS } from "./signing";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const ME = vectors.account;
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const ORDERS: [PairOrder, PairOrder] = [
  { side: "buy", kind: "stop", reduceOnly: false, name: "Buy stop", price: fixedFromInt(101_000) },
  { side: "sell", kind: "stop", reduceOnly: false, name: "Sell stop", price: parseFixed("99000.5") ?? 0n },
];
const PAIR = { market: 1, qty: parseFixed("0.1") ?? 0n, orders: ORDERS };
const accepted = (client_id: number, order_id: number): EngineEvent => ({ type: "order_accepted", account: ME, client_id, order_id });

/** A logged-in store over a node that answers `events`, and its wallet prompt count after the login. */
async function setup(events: EngineEvent[]) {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events });
  const prompts = () => kit.provider.calls.filter((c) => c.method === "eth_signTypedData_v4").length;
  return { ...kit, prompts, loginPrompts: prompts() };
}
const posted = (client: ActionClient) => client.posted.filter((p) => p.route === "oco").map((p) => p.body as OcoRequest);

describe("placing a pair", () => {
  it("sends one request the session key signs over OcoRequest, with both legs and no wallet prompt, and says nothing", async () => {
    const { client, store, prompts, loginPrompts } = await setup([accepted(1, 7), accepted(2, 8)]);
    expect(await placePair(store, PAIR)).toBe(true);
    const [body, ...more] = posted(client);
    expect(more).toEqual([]);
    expect(body?.legs.map((l) => [l.market, l.side, l.qty, l.kind, l.reduce_only])).toEqual([[1, "buy", "0.1", { kind: "stop", price: "101000" }, false], [1, "sell", "0.1", { kind: "stop", price: "99000.5" }, false]]);
    expect(body?.auth?.nonce).toBe(4);
    if (body === undefined) throw new Error("the pair was posted");
    expect(await signerOf(ocoTypedData(DOMAIN, { account: body.account, legs: body.legs }, TERMS), body.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(prompts()).toBe(loginPrompts);
    expect(store.getSnapshot().notices).toEqual({});
  });

  it("gives each leg its own client id", async () => {
    const { client, store } = await setup([accepted(1, 7), accepted(2, 8)]);
    await placePair(store, PAIR);
    const ids = posted(client)[0]?.legs.map((l) => l.client_id) ?? [];
    expect(new Set(ids).size).toBe(2);
  });

  it("reads the account again once the pair is placed, so Orders lists both legs with their links", async () => {
    const { client, store } = await setup([accepted(1, 7), accepted(2, 8)]);
    const leg = (order_id: number, link: number) => ({ order_id, client_id: order_id - 6, market: 1, side: "buy" as const, qty: "0.1", kind: { kind: "stop" as const, price: "101000" }, reduce_only: false, link });
    expect(store.getSnapshot().account?.orders ?? []).toEqual([]);
    client.orders = { 7: leg(7, 8), 8: leg(8, 7) };
    await placePair(store, PAIR);
    expect(store.getSnapshot().account?.orders.map((o) => [o.order_id, o.link])).toEqual([[7, 8], [8, 7]]);
  });

  it("sends nothing for a size of zero or a market it does not list", async () => {
    const { client, store } = await setup([]);
    expect(await placePair(store, { ...PAIR, qty: 0n })).toBe(false);
    expect(await placePair(store, { ...PAIR, market: 99 })).toBe(false);
    expect(posted(client)).toEqual([]);
  });
});

describe("a refused pair", () => {
  const refused = (client_id: number, reason: Extract<EngineEvent, { type: "order_rejected" }>["reason"]): EngineEvent => ({ type: "order_rejected", account: ME, client_id, reason });

  it("says a pair short of places needs two, at the ticket, without naming a leg", async () => {
    const { client, store } = await setup([]);
    client.answer = () => ({ seq: 5, events: [refused(posted(client)[0]?.legs[1].client_id ?? 0, { kind: "tier_order_limit", tier: 0, max: 25 })] });
    expect(await placePair(store, PAIR)).toBe(false);
    expect(store.getSnapshot().notices.ticket).toMatchObject({ tone: "error", text: "Working order limit reached. A pair needs two free working order places, and volume tier 0 allows up to 25 working orders at a time. Cancel working orders until two places are free, or trade more to reach a higher tier." });
  });

  it("names the order another refusal concerns, from the client id the node gives it", async () => {
    const { client, store } = await setup([]);
    client.answer = () => ({ seq: 5, events: [refused(posted(client)[0]?.legs[1].client_id ?? 0, { kind: "invalid_order", reason: "trigger price" })] });
    expect(await placePair(store, PAIR)).toBe(false);
    expect(store.getSnapshot().notices.ticket?.text).toMatch(/^The sell stop order was not accepted\. /);
  });

  it("gives a refusal of the whole request, which names no leg, as the node words it", async () => {
    const { store } = await setup([refused(0, { kind: "oco_unsupported" })]);
    expect(await placePair(store, PAIR)).toBe(false);
    expect(store.getSnapshot().notices.ticket?.text).toBe("This server does not yet support placing a pair of linked orders.");
  });
});
