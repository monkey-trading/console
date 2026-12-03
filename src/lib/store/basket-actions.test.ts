/** Tests for placing and closing a basket against a live client whose answers the test sets: session-signed, one request, one signature. */

import { describe, expect, it } from "vitest";

import { multiTypedData, requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import type { MultiOrderRequest, MultiPreviewWire } from "../engine/multi-types";
import type { EngineEvent } from "../engine/types";
import { parseFixed } from "../fixed";
import { applyActing } from "./acting";
import { placeBasket, closeBasket } from "./basket-actions";
import { ActionClient, keyed, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { REQUEST_TTL_MS } from "./signing";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const ME = vectors.account;
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const LEGS = [
  { market: 1, side: "buy" as const, qty: parseFixed("0.5") ?? 0n, quoted: parseFixed("100000") ?? 0n },
  { market: 2, side: "sell" as const, qty: parseFixed("10") ?? 0n, quoted: parseFixed("3000") ?? 0n },
];
const fill = (order_id: number, market: number, side: "buy" | "sell", qty: string): EngineEvent => ({ type: "fill", account: ME, order_id, market, side, qty, price: "1", index: "1", spread_bps: 0, realised_pnl: "0", profit_fee: "0", position: qty, liquidation: false });
const FILLED: EngineEvent[] = [{ type: "multi_order_accepted", account: ME, group: 5, legs: [[0, 7], [1, 8]] }, fill(7, 1, "buy", "0.5"), fill(8, 2, "sell", "10")];

async function setup(events: EngineEvent[]) {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events });
  const prompts = () => kit.provider.calls.filter((c) => c.method === "eth_signTypedData_v4").length;
  return { ...kit, prompts, loginPrompts: prompts() };
}
const posted = (client: ActionClient) => client.posted.filter((p) => p.route === "multi").map((p) => p.body as MultiOrderRequest);

describe("placing a basket", () => {
  it("sends one request the session key signs over MultiOrderRequest, with every leg and its price, and no wallet prompt", async () => {
    const { client, store, prompts, loginPrompts } = await setup(FILLED);
    expect(await placeBasket(store, LEGS)).toBe(true);
    const [body, ...more] = posted(client);
    expect(more).toEqual([]);
    expect(body?.legs).toEqual([{ market: 1, side: "buy", qty: "0.5", quoted: "100000" }, { market: 2, side: "sell", qty: "10", quoted: "3000" }]);
    expect(body?.max_slippage_bps).toBe(25);
    expect(body?.reduce_only).toBeUndefined();
    if (body === undefined) throw new Error("the order was posted");
    expect(await signerOf(multiTypedData(DOMAIN, { account: body.account, legs: body.legs, max_slippage_bps: body.max_slippage_bps }, TERMS), body.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(prompts()).toBe(loginPrompts);
  });

  it("says what filled, in words, on the basket's own surface (a market the page does not list is named by its number)", async () => {
    const { store } = await setup(FILLED);
    await placeBasket(store, LEGS);
    expect(store.getSnapshot().notices.basket).toMatchObject({ tone: "info", text: "Your order filled: you bought 0.5 BTC-USD and sold 10 market 2."  });
  });

  it("names the leg a refusal concerns, and that nothing traded", async () => {
    const { store } = await setup([{ type: "multi_order_rejected", account: ME, leg: 1, reason: { kind: "market_closed" } }]);
    expect(await placeBasket(store, LEGS)).toBe(false);
    expect(store.getSnapshot().notices.basket).toMatchObject({ tone: "error", text: "The second leg, in market 2, was not accepted. This market is closed. Nothing was traded." });
  });

  it("sends reduce only when asked", async () => {
    const { client, store } = await setup(FILLED);
    await placeBasket(store, LEGS, true);
    expect(posted(client)[0]?.reduce_only).toBe(true);
  });
});

describe("closing a basket", () => {
  const closing = [{ market: 1, side: "sell" as const, qty: "0.5" }, { market: 2, side: "buy" as const, qty: "10" }];
  const answer = (refused: MultiPreviewWire["refused"]): MultiPreviewWire => ({ seq: 1, account: ME, reduce_only: true, equity: "1", initial_margin: "1", maintenance_margin: "1", refused,
    legs: [{ market: 1, side: "sell", fill: { qty: "0.5", price: "99900", mid: "100000", spread_bps: 1, increases: false } }, { market: 2, side: "buy", fill: { qty: "10", price: "3001", mid: "3000", spread_bps: 1, increases: false } }] });

  it("prices the opposite legs by the server's preview, then sends them reduce-only at those prices", async () => {
    const { client, store } = await setup(FILLED);
    client.previewMulti = async () => answer(null);
    await closeBasket(store, closing);
    const [body] = posted(client);
    expect(body?.reduce_only).toBe(true);
    expect(body?.legs).toEqual([{ market: 1, side: "sell", qty: "0.5", quoted: "99900" }, { market: 2, side: "buy", qty: "10", quoted: "3001" }]);
  });

  it("sends nothing when the preview would refuse a leg, and says which", async () => {
    const { client, store } = await setup(FILLED);
    client.previewMulti = async () => answer({ leg: 0, reason: { kind: "reduce_only" } });
    await closeBasket(store, closing);
    expect(posted(client)).toEqual([]);
    expect(store.getSnapshot().notices.basket?.text).toMatch(/^The first leg, in BTC-USD, would be refused\./);
  });

  it("sends nothing when the server cannot price the legs", async () => {
    const { client, store } = await setup(FILLED);
    client.previewMulti = async () => { throw new Error("down"); };
    await closeBasket(store, closing);
    expect(posted(client)).toEqual([]);
    expect(store.getSnapshot().notices.basket?.tone).toBe("error");
  });

  it("sends one order for two presses, whichever answer of the preview comes last", async () => {
    const { client, store } = await setup(FILLED);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    client.previewMulti = async () => { await gate; return answer(null); };
    const first = closeBasket(store, closing);
    const second = closeBasket(store, closing);
    release();
    await Promise.all([first, second]);
    expect(posted(client)).toHaveLength(1);
    expect(store.getSnapshot().busy).toBe(false);
  });

  it("sends nothing once a position the basket made is larger than it made it, as after a split, whatever the history on screen says", async () => {
    const { client, store } = await setup(FILLED);
    store.patch({ account: { positions: [{ market: 1, qty: 2_000_000_000n, entry: 0n, closeout: null }], orders: [] } as never });
    await closeBasket(store, closing);
    expect(posted(client)).toEqual([]);
    expect(store.getSnapshot().notices.basket?.text).toMatch(/share split/);
  });

  it("sends nothing when a position grows while the legs are priced", async () => {
    const { client, store } = await setup(FILLED);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    client.previewMulti = async () => { await gate; return answer(null); };
    store.patch({ account: { positions: [{ market: 1, qty: 500_000_000n, entry: 0n, closeout: null }], orders: [] } as never });
    const closed = closeBasket(store, closing);
    store.patch({ account: { positions: [{ market: 1, qty: 2_000_000_000n, entry: 0n, closeout: null }], orders: [] } as never });
    release();
    await closed;
    expect(posted(client)).toEqual([]);
    expect(store.getSnapshot().notices.basket?.text).toMatch(/share split/);
    expect(store.getSnapshot().busy).toBe(false);
  });

  it("keeps a failed pricing's notice from another account the terminal has moved to", async () => {
    const { client, store } = await setup(FILLED);
    let fail: () => void = () => undefined;
    client.previewMulti = () => new Promise((_, reject) => { fail = () => reject(new Error("down")); });
    const closed = closeBasket(store, closing);
    store.patch({ subAccounts: { acting: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc", owned: [{ index: 0, account: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" }], read: true } });
    fail();
    await closed;
    expect(store.getSnapshot().notices.basket).toBeUndefined();
  });

  it("signs nothing for another account when the terminal moves while the legs are priced", async () => {
    const { client, store } = await setup(FILLED);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    client.previewMulti = async () => { await gate; return answer(null); };
    const closed = closeBasket(store, closing);
    store.patch({ subAccounts: { acting: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc", owned: [{ index: 0, account: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" }], read: true } });
    release();
    await closed;
    expect(posted(client)).toEqual([]);
    expect(store.getSnapshot().busy).toBe(false);
  });
});

describe("a basket's notice", () => {
  it("goes when the terminal moves to another account", async () => {
    const { store } = await setup(FILLED);
    await placeBasket(store, LEGS);
    expect(store.getSnapshot().notices.basket).toBeDefined();
    applyActing(store, "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc");
    expect(store.getSnapshot().notices.basket).toBeUndefined();
  });

  it("is never signed for an account other than the one the legs were priced for", async () => {
    const { client, store } = await setup(FILLED);
    expect(await placeBasket(store, LEGS, true, "basket", "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc")).toBe(false);
    expect(posted(client)).toEqual([]);
  });
});
