/** Tests for a bet in the mock: buying yes and no at the ask, selling back at the bid, and each of the engine's refusals in its order. */

import { describe, expect, it } from "vitest";

import type { BinaryStrikeWire } from "../engine/binary-types";
import type { OrderRequest } from "../engine/types";
import { fixedFromInt, fixedFromWire, fixedToWire, SCALE } from "../fixed";
import { auth, funded, ME } from "./test-helpers";
import type { MockNode } from "./index";

/** The question listed at `index` of BTC-USD's first expiry, as the read gives it. */
async function strikeAt(node: MockNode, index = 6): Promise<BinaryStrikeWire> {
  const strike = (await node.client.binaries()).underlyings[0]?.expiries[0]?.strikes[index];
  if (strike === undefined) throw new Error("no strike listed there");
  return strike;
}

const bet = (node: MockNode, strike: BinaryStrikeWire, side: "buy" | "sell", qty: string, quoted: string, extra: Partial<OrderRequest> = {}) =>
  node.client.placeOrder({ account: ME, client_id: 7, market: strike.market, side, qty, kind: { kind: "market", quoted }, auth: auth(node), ...extra });

const refusal = (reason: string) => [{ type: "order_rejected", account: ME, client_id: 7, reason: { kind: "binary_unavailable", reason } }];

describe("a bet in the mock", () => {
  it("buys yes at the ask, its price leaving the account's cash, and holds it as yes", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    const ask = strike.yes?.ask ?? "0";
    const before = node.client.state.account(ME).balance;
    const result = await bet(node, strike, "buy", "10", ask);
    expect(result.events[1]).toEqual({ type: "binary_filled", account: ME, market: strike.market, side: "buy", qty: "10", price: ask, cash: fixedToWire(-fixedFromWire(ask) * 10n), held: "10", question: expect.objectContaining({ underlying_symbol: "BTC-USD", market: strike.market }) });
    expect(node.client.state.account(ME).balance).toBe(before - fixedFromWire(ask) * 10n);
    expect((await node.client.account(ME)).binaries?.[String(strike.market)]).toMatchObject({ side: "yes", contracts: "10", paid_per_contract: ask, payout_if_wins: "10" });
  });

  it("buys no with a sell at one less the bid, and sells it back with a buy at one less the ask", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    const [bid, ask] = [fixedFromWire(strike.yes?.bid ?? "0"), fixedFromWire(strike.yes?.ask ?? "0")];
    const before = node.client.state.account(ME).balance;
    const opened = await bet(node, strike, "sell", "5", strike.yes?.bid ?? "0");
    expect(opened.events[1]).toMatchObject({ type: "binary_filled", side: "sell", price: strike.yes?.bid, held: "-5" });
    expect((await node.client.account(ME)).binaries?.[String(strike.market)]).toMatchObject({ side: "no", contracts: "5", paid_per_contract: strike.no?.ask });
    const closed = await bet(node, strike, "buy", "5", strike.yes?.ask ?? "0", { reduce_only: true });
    expect(closed.events[1]).toMatchObject({ type: "binary_filled", side: "buy", price: strike.yes?.ask, held: "0" });
    // Paid one less the bid, received one less the ask: the spread is the round trip's cost.
    expect(node.client.state.account(ME).balance).toBe(before - 5n * (SCALE - bid) + 5n * (SCALE - ask));
    expect((await node.client.account(ME)).binaries).toBeUndefined();
  });

  it("refuses an order that would turn yes into no, and a reduce-only order that adds", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    await bet(node, strike, "buy", "3", strike.yes?.ask ?? "0");
    expect((await bet(node, strike, "sell", "4", strike.yes?.bid ?? "0")).events).toEqual(refusal("a sell does not turn yes into no, nor a buy no into yes: close first"));
    expect((await bet(node, strike, "buy", "1", strike.yes?.ask ?? "0", { reduce_only: true })).events).toEqual(refusal("only a reduction is taken"));
  });

  it("refuses a part contract, a quoted price outside 0 to 1, and a price that moved past the house's limit", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    const ask = fixedFromWire(strike.yes?.ask ?? "0");
    expect((await bet(node, strike, "buy", "1.5", strike.yes?.ask ?? "0")).events).toEqual(refusal("a binary is bought in whole contracts of at least one"));
    expect((await bet(node, strike, "buy", "1", "1")).events).toEqual(refusal("the quoted yes price is between 0 and 1"));
    // The house's limit is its underlying's 50 bps of the 1 a contract pays: half a cent.
    expect((await bet(node, strike, "buy", "1", fixedToWire(ask - SCALE / 200n - 1n))).events).toEqual(refusal("the quote moved past the bound"));
    expect((await bet(node, strike, "buy", "1", fixedToWire(ask - SCALE / 200n))).events[1]).toMatchObject({ type: "binary_filled", price: strike.yes?.ask });
  });

  it("refuses a bet that costs more than the account's withdrawable cash", async () => {
    const node = await funded(10);
    const strike = await strikeAt(node);
    expect((await bet(node, strike, "buy", "100", strike.yes?.ask ?? "0")).events).toEqual(refusal("the price is more than the account's withdrawable cash"));
  });

  it("refuses every order from the cut-off, 45 minutes before expiry, and names a stale level and a missing index", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    const expiry = (await node.client.binaries()).underlyings[0]?.expiries[0];
    node.controls.setHalted(1, true);
    expect((await bet(node, strike, "buy", "1", strike.yes?.ask ?? "0")).events).toEqual(refusal("the underlying has no index"));
    node.controls.setHalted(1, false);
    node.client.state.binaries.levelSetAt.set(1, node.client.state.now - 600_000);
    expect((await bet(node, strike, "buy", "1", strike.yes?.ask ?? "0")).events).toEqual(refusal("the volatility level is stale"));
    node.client.tick((expiry?.cutoff_ms ?? 0) + 1);
    expect((await bet(node, strike, "buy", "1", strike.yes?.ask ?? "0")).events).toEqual(refusal("past the cut-off: nothing trades until settlement"));
  });

  it("refuses a buy past the strike's share of the house's capital, and takes a sale back past it", async () => {
    const node = await funded(1_000);
    const strike = await strikeAt(node);
    await bet(node, strike, "buy", "10", strike.yes?.ask ?? "0");
    // A house this small takes about 15 USD of loss on a daily strike: 1.536% of 1,000.
    node.client.state.houseCash = fixedFromInt(1_000);
    expect((await bet(node, strike, "buy", "100", strike.yes?.ask ?? "0")).events).toEqual(refusal("the strike's share of the house's capital is reached"));
    expect((await bet(node, strike, "sell", "10", strike.yes?.bid ?? "0")).events[1]).toMatchObject({ type: "binary_filled", held: "0" });
  });
});
