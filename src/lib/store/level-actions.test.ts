/** Tests for setting a position's levels and for an order naming them, against a live client whose answers the test sets: session-signed, one request each. */

import { describe, expect, it } from "vitest";

import { EngineError } from "../engine/client";
import { orderTypedData, positionLevelsTypedData, requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import type { EngineEvent, OrderRequest, PositionLevelsRequest } from "../engine/types";
import { fixedFromInt, parseFixed } from "../fixed";
import type { Levels } from "../levels";
import { placeOrder } from "./actions";
import { setPositionLevels } from "./level-actions";
import { settle } from "../engine/test-kit";
import { ActionClient, connected, keyed, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { REQUEST_TTL_MS } from "./signing";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const ME = vectors.account;
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const LEVELS = { takeProfit: fixedFromInt(105_000), stopLoss: parseFixed("95000.5") ?? 0n, trailBps: null, guaranteed: false };

/** A logged-in store over a node that answers `events`, and its wallet prompt count after the login. */
async function setup(events: EngineEvent[]) {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events });
  const prompts = () => kit.provider.calls.filter((c) => c.method === "eth_signTypedData_v4").length;
  return { ...kit, prompts, loginPrompts: prompts() };
}

const posted = (client: ActionClient, route: string) => client.posted.filter((p) => p.route === route).map((p) => p.body);

describe("setting a position's levels", () => {
  it("sends one request the session key signs over SetPositionLevels, with no wallet prompt, and says nothing", async () => {
    const { client, store, prompts, loginPrompts } = await setup([{ type: "position_levels_set", account: ME, market: 1, take_profit: "105000", stop_loss: "95000.5" }]);
    expect(await setPositionLevels(store, 1, LEVELS)).toBe(true);
    const [body] = posted(client, "levels") as PositionLevelsRequest[];
    expect(body).toMatchObject({ account: ME, market: 1, take_profit: "105000", stop_loss: "95000.5", auth: { nonce: 4 } });
    expect(await signerOf(positionLevelsTypedData(DOMAIN, { account: ME, market: 1, take_profit: "105000", stop_loss: "95000.5" }, TERMS), body?.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(prompts()).toBe(loginPrompts);
    expect(store.getSnapshot().notices).toEqual({});
  });

  it("removes both with a request that names neither", async () => {
    const { client, store } = await setup([{ type: "position_levels_set", account: ME, market: 1 }]);
    expect(await setPositionLevels(store, 1, { takeProfit: null, stopLoss: null, trailBps: null, guaranteed: false })).toBe(true);
    expect(posted(client, "levels")[0]).not.toHaveProperty("take_profit");
    expect(posted(client, "levels")[0]).not.toHaveProperty("stop_loss");
  });

  it("says why the node refused it on the editor's own surface, ignoring another account's refusal in the same answer", async () => {
    const other: EngineEvent = { type: "order_rejected", account: "0x0000000000000000000000000000000000000bad", client_id: 0, reason: { kind: "unknown_market" } };
    const mine: EngineEvent = { type: "order_rejected", account: ME, client_id: 0, reason: { kind: "level_too_close", level: "100100", min_distance_bps: 30, reference: "99980" } };
    const { store } = await setup([other, mine]);
    expect(await setPositionLevels(store, 1, LEVELS)).toBe(false);
    expect(store.getSnapshot().notices.levels).toMatchObject({ tone: "error", text: expect.stringContaining("The level 100,100 was not accepted.") });
  });

  it("names on the refusal the field a level too close concerns, by the level as the node writes it, so the dialog shows it under that field", async () => {
    const tooClose = (level: string): EngineEvent => ({ type: "order_rejected", account: ME, client_id: 0, reason: { kind: "level_too_close", level, min_distance_bps: 30, reference: "99980" } });
    const refusal = async (level: string, levels: Levels = LEVELS) => {
      const { store } = await setup([tooClose(level)]);
      expect(await setPositionLevels(store, 1, levels)).toBe(false);
      return store.getSnapshot().notices.levels;
    };
    expect(await refusal("105000")).toMatchObject({ tone: "error", field: "take_profit" });
    expect(await refusal("95000.500")).toMatchObject({ tone: "error", field: "stop_loss" });
    // With no stop loss sent, a refusal naming another level concerns neither field.
    expect(await refusal("95000", { ...LEVELS, stopLoss: null })).not.toHaveProperty("field");
  });

  it("says a levels request refused for the working order limit was refused because the levels take a slot", async () => {
    const atLimit = async (reason: { kind: "tier_order_limit"; tier: number; max: number } | { kind: "too_many_orders"; max: number }) => {
      const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 0, reason }]);
      expect(await setPositionLevels(store, 1, LEVELS)).toBe(false);
      return store.getSnapshot().notices.levels?.text;
    };
    expect(await atLimit({ kind: "tier_order_limit", tier: 1, max: 50 })).toBe("Working order limit reached. Volume tier 1 allows up to 50 working orders at a time, and the take profit and stop loss on a position together count as one. Cancel a working order, or remove the levels from another position, to set levels here.");
    expect(await atLimit({ kind: "too_many_orders", max: 25 })).toBe("Working order limit reached. Your account can have up to 25 working orders at a time, and the take profit and stop loss on a position together count as one. Cancel a working order, or remove the levels from another position, to set levels here.");
  });

  it("matches the refusal to the account that sent the request, though another is connected when the answer lands", async () => {
    const mine: EngineEvent = { type: "order_rejected", account: ME, client_id: 0, reason: { kind: "level_too_close", level: "100100", min_distance_bps: 30, reference: "99980" } };
    const { client, store } = await setup([]);
    client.answer = () => {
      store.setWallet({ address: "0x0000000000000000000000000000000000000b0b", label: "Other wallet" });
      return { seq: 6, events: [mine] };
    };
    expect(await setPositionLevels(store, 1, LEVELS)).toBe(false);
  });

  it("takes another account's refusal alone as no refusal of its own", async () => {
    const { store } = await setup([{ type: "order_rejected", account: "0x0000000000000000000000000000000000000bad", client_id: 0, reason: { kind: "unknown_market" } }]);
    expect(await setPositionLevels(store, 1, LEVELS)).toBe(true);
    expect(store.getSnapshot().notices.levels).toBeUndefined();
  });

  it("says a node that predates the route does not support levels", async () => {
    const { client, store } = await setup([]);
    client.answer = () => { throw new EngineError(404, "not found"); };
    expect(await setPositionLevels(store, 1, LEVELS)).toBe(false);
    expect(store.getSnapshot().notices.levels?.text).toBe("This server does not support take-profit and stop-loss levels yet.");
  });
});

describe("an order naming levels", () => {
  it("is signed with them over OrderWithLevels, and one naming none over OrderRequest", async () => {
    const { client, store } = await setup([{ type: "order_accepted", account: ME, client_id: 1, order_id: 9 }, { type: "fill", account: ME, order_id: 9, market: 1, side: "buy", qty: "1", price: "100", index: "100", spread_bps: 0, realised_pnl: "0", profit_fee: "0", position: "1", liquidation: false }]);
    const params = { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 25 }, reduceOnly: false } as const;
    await placeOrder(store, { ...params, levels: { takeProfit: fixedFromInt(105_000), stopLoss: null, trailBps: null, guaranteed: false } });
    await placeOrder(store, params);
    const [withLevels, without] = posted(client, "order") as OrderRequest[];
    expect(withLevels).toMatchObject({ take_profit: "105000" });
    expect(withLevels).not.toHaveProperty("stop_loss");
    expect(without).not.toHaveProperty("take_profit");
    if (withLevels?.auth === undefined) throw new Error("the order was not signed");
    const { auth, ...order } = withLevels;
    expect(await signerOf(orderTypedData(DOMAIN, order, { nonce: auth.nonce, expiresAt: auth.expires_at }), auth.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(orderTypedData(DOMAIN, order, TERMS).primaryType).toBe("OrderWithLevels");
  });

  it("words the refusal of a trailing stop's first stop as a distance, and a take profit's as a level", async () => {
    const tooClose = (level: string): EngineEvent => ({ type: "order_rejected", account: ME, client_id: 1, reason: { kind: "level_too_close", level, min_distance_bps: 30, reference: "99980" } });
    const params = { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 25 }, reduceOnly: false, levels: { takeProfit: fixedFromInt(105_000), stopLoss: null, trailBps: 150, guaranteed: false } } as const;
    const trail = await setup([tooClose("98500")]);
    expect(await placeOrder(trail.store, params)).toBe(false);
    expect(trail.store.getSnapshot().notices.ticket?.text).toMatch(/^Trailing distance too small\./);
    const take = await setup([tooClose("105000")]);
    expect(await placeOrder(take.store, params)).toBe(false);
    expect(take.store.getSnapshot().notices.ticket?.text).toMatch(/^The level 105,000 was not accepted\./);
  });

  it("names a trailing stop by its distance, signed over OrderWithTrail", async () => {
    const { client, store } = await setup([{ type: "order_accepted", account: ME, client_id: 1, order_id: 9 }]);
    await placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(1), kind: { kind: "limit", price: fixedFromInt(99_000) }, reduceOnly: false, levels: { takeProfit: fixedFromInt(102_000), stopLoss: null, trailBps: 150, guaranteed: false } });
    const [body] = posted(client, "order") as OrderRequest[];
    expect(body).toMatchObject({ take_profit: "102000", trail_bps: 150 });
    expect(body).not.toHaveProperty("stop_loss");
    if (body?.auth === undefined) throw new Error("the order was not signed");
    const { auth, ...order } = body;
    const typed = orderTypedData(DOMAIN, order, { nonce: auth.nonce, expiresAt: auth.expires_at });
    expect(typed.primaryType).toBe("OrderWithTrail");
    expect(await signerOf(typed, auth.signature)).toBe(store.sessionKey?.address.toLowerCase());
  });
});

describe("setting a position's trailing stop", () => {
  const TRAIL: Levels = { takeProfit: fixedFromInt(105_000), stopLoss: null, trailBps: 150, guaranteed: false };

  it("sends its distance in place of a stop loss, signed over SetPositionTrail by the session key", async () => {
    const { client, store, prompts, loginPrompts } = await setup([{ type: "position_levels_set", account: ME, market: 1, take_profit: "105000", trail_bps: 150 }]);
    expect(await setPositionLevels(store, 1, TRAIL)).toBe(true);
    const [body] = posted(client, "levels") as PositionLevelsRequest[];
    expect(body).toMatchObject({ account: ME, market: 1, take_profit: "105000", trail_bps: 150, auth: { nonce: 4 } });
    expect(body).not.toHaveProperty("stop_loss");
    const typed = positionLevelsTypedData(DOMAIN, { account: ME, market: 1, take_profit: "105000", trail_bps: 150 }, TERMS);
    expect(typed.primaryType).toBe("SetPositionTrail");
    expect(await signerOf(typed, body?.auth?.signature)).toBe(store.sessionKey?.address.toLowerCase());
    expect(prompts()).toBe(loginPrompts);
    expect(store.getSnapshot().notices).toEqual({});
  });

  it("shows the node's refusal of its first stop, or of its distance, under the stop's field", async () => {
    const refusal = async (reason: Extract<EngineEvent, { type: "order_rejected" }>["reason"]) => {
      const { store } = await setup([{ type: "order_rejected", account: ME, client_id: 0, reason }]);
      expect(await setPositionLevels(store, 1, TRAIL)).toBe(false);
      return store.getSnapshot().notices.levels;
    };
    // The first stop is a price no field holds, so a refusal naming it concerns the stop's field.
    expect(await refusal({ kind: "level_too_close", level: "98500", min_distance_bps: 30, reference: "99980" })).toMatchObject({ tone: "error", field: "stop_loss", text: "Trailing distance too small. In this market, a stop must be at least 0.3% beyond the closing price, which was 99,980 when your request was processed, and a trailing stop of 1.5% started too close to it. Set a larger distance." });
    expect(await refusal({ kind: "trail_out_of_range", bps: 10, min_bps: 30, max_bps: 5_000 })).toMatchObject({ tone: "error", field: "stop_loss", text: expect.stringContaining("Trailing distance outside the limits.") });
    expect(await refusal({ kind: "level_too_close", level: "105000", min_distance_bps: 30, reference: "99980" })).toMatchObject({ field: "take_profit" });
  });
});

describe("a levels request closed over while the wallet is asked", () => {
  /** The trader pressed Save with no session key held, then closed the dialog (which clears the dialog's notice) before answering the wallet. */
  async function asked() {
    const kit = await connected();
    kit.store.patch({ sessionRefusal: { kind: "unknown_market" } });
    const sign = kit.wallet.sign.bind(kit.wallet);
    let release!: (outcome: "sign" | "decline") => void;
    const gate = new Promise<"sign" | "decline">((resolve) => { release = resolve; });
    kit.wallet.sign = async (request) => {
      if ((await gate) === "decline") throw Object.assign(new Error("You declined in your wallet."), { code: 4001 });
      return sign(request);
    };
    const saving = setPositionLevels(kit.store, 1, LEVELS);
    await settle();
    expect(kit.store.getSnapshot().busy).toBe(true);
    kit.store.clearNotice("levels");
    return { ...kit, saving, release };
  }

  it("shows the wallet's decline on the levels surface, above the positions, once it answers", async () => {
    const { store, saving, release } = await asked();
    expect(store.getSnapshot().notices.levels?.tone).not.toBe("error");
    release("decline");
    expect(await saving).toBe(false);
    expect(store.getSnapshot().busy).toBe(false);
    expect(store.getSnapshot().notices.levels).toMatchObject({ tone: "error", text: "You declined in your wallet." });
  });

  it("sends nothing while the wallet is asked, and shows the node's refusal on the levels surface once it answers", async () => {
    const { client, store, saving, release } = await asked();
    client.answer = () => ({ seq: 5, events: [{ type: "order_rejected", account: ME, client_id: 0, reason: { kind: "level_too_close", level: "105000", min_distance_bps: 30, reference: "99980" } }] });
    expect(posted(client, "levels")).toHaveLength(0);
    release("sign");
    expect(await saving).toBe(false);
    expect(posted(client, "levels")).toHaveLength(1);
    expect(store.getSnapshot().notices.levels).toMatchObject({ tone: "error", field: "take_profit" });
  });
});
