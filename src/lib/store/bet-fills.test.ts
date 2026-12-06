/**
 * Tests for the fills of bets that no account read on screen shows yet, as the store keeps them: a read numbered as it starts and a fill
 * at its reply, the fills kept as the page comes and goes and the account in use changes, released only by a read started after them,
 * a read older than the one on screen refused, and an order that may have run with no answer held the same way.
 */

import { describe, expect, it, vi } from "vitest";

import { knownQty, standingFills } from "../bet-ticket";
import { EngineError } from "../engine/client";
import vectors from "../engine/eip712-vectors.json";
import { UntrustedError } from "../engine/trust-errors";
import type { EngineEvent } from "../engine/types";
import { fixedFromInt, parseFixed } from "../fixed";
import { actingAddress } from "../sub-accounts";
import { chooseAccount } from "./acting";
import { loadAccount } from "./account";
import { placeBet, type BetRequest } from "./bet-actions";
import { keyed } from "./live-kit";
import type { ConsoleStore } from "./store";

const ME = vectors.account.toLowerCase();
const SUB = "0x00000000000000000000000000000000000000bb";
const STRIKE = 1_073_741_830;
const BUY: BetRequest = { market: STRIKE, contracts: fixedFromInt(5), order: { side: "sell", quoted: parseFixed("0.6") ?? 0n, maxSlippageBps: 25 }, sellBack: false, summary: "buy 5 No contracts at $0.400 each on whether BTC will settle at or above $99,000 at 08:00 UTC on 29 October" };
const filled: EngineEvent[] = [{ type: "order_accepted", account: ME, client_id: 1, order_id: 9 }, { type: "binary_filled", account: ME, market: STRIKE, side: "sell", qty: "5", price: "0.6", cash: "-2", held: "-5" }];

/** A logged-in store over a node that fills the bet, and a way to hold its account reads open, or fail them, from now on. */
async function setup() {
  const kit = await keyed();
  kit.client.credited = true;
  kit.client.answer = () => ({ seq: 5, events: filled });
  const real = kit.client.account.bind(kit.client);
  const reads = { mode: "answer" as "answer" | "fail" | "hold", held: [] as (() => void)[], owned: false };
  kit.client.account = async () => {
    if (reads.mode === "fail") throw new EngineError(500, "the server did not respond");
    if (reads.mode === "hold") await new Promise<void>((resolve) => reads.held.push(resolve));
    const view = await real();
    return reads.owned ? { ...view, sub_accounts: [{ index: 1, account: SUB }] } : view;
  };
  return { ...kit, reads };
}

/** The fills that stand for the account in use, against the read on screen, as the bets page reads them from the store. */
const standing = (store: ConsoleStore) => standingFills(store.bets.fills(), actingAddress(store.getSnapshot()), store.getSnapshot().account?.readSerial ?? null);
/** Each account read the screen shows, by number, from now on. */
function shownReads(store: ConsoleStore): number[] {
  const seen: number[] = [];
  store.subscribe(() => {
    const serial = store.getSnapshot().account?.readSerial;
    if (serial !== undefined && serial !== seen.at(-1)) seen.push(serial);
  });
  return seen;
}

describe("a fill no read on screen shows yet", () => {
  it("is numbered at its reply, so a read started while its order was under way does not release it", async () => {
    const { client, store } = await setup();
    let during = 0;
    client.answer = () => {
      void loadAccount(store, true);
      during = store.bets.started;
      return { seq: 5, events: filled };
    };
    const fill = await placeBet(store, BUY, "bet");
    expect(during).toBeGreaterThan(0);
    expect(fill?.after).toBeGreaterThanOrEqual(during);
  });

  it("is released only by a read numbered at its start, so one started before the reply and answered after it does not release it", async () => {
    const { reads, store } = await setup();
    reads.mode = "hold";
    void store.refresh(true);
    await vi.waitFor(() => expect(reads.held).toHaveLength(1));
    reads.mode = "answer";
    const fill = await placeBet(store, BUY, "bet");
    if (fill === null) throw new Error("the bet filled");
    expect(store.bets.fills()).toEqual([fill]);
    const seen = shownReads(store);
    reads.held.forEach((open) => open());
    await vi.waitFor(() => expect(seen.some((serial) => serial > fill.after)).toBe(true));
    expect(seen[0]).toBeLessThanOrEqual(fill.after);
    expect(store.bets.fills()).toEqual([]);
  });

  it("stays in the store while reads fail, so a page that is left and opened again still holds its question", async () => {
    const { reads, store } = await setup();
    reads.mode = "fail";
    const fill = await placeBet(store, BUY, "bet");
    await store.refresh(true);
    await store.refresh(true);
    expect(store.bets.fills()).toEqual([fill]);
    expect(knownQty(STRIKE, store.getSnapshot().account?.binaries, standing(store))).toBe(fixedFromInt(-5));
    reads.mode = "answer";
    await store.refresh(true);
    expect(store.bets.fills()).toEqual([]);
  });

  it("stays across a switch to another account and back, while a read started before the fill lands after it and the reads after fail", async () => {
    const { reads, store } = await setup();
    reads.owned = true;
    await store.refresh(true);
    expect(store.getSnapshot().subAccounts.owned.map((owned) => owned.account)).toEqual([SUB]);
    reads.mode = "hold";
    void store.refresh(true);
    await vi.waitFor(() => expect(reads.held).toHaveLength(1));
    reads.mode = "answer";
    const fill = await placeBet(store, BUY, "bet");
    if (fill === null) throw new Error("the bet filled");
    reads.mode = "fail";
    chooseAccount(store, SUB);
    chooseAccount(store, null);
    reads.held.forEach((open) => open());
    await store.refresh(true);
    // The read from before the fill is on screen, and the fill still holds what the account holds in its question.
    expect(store.getSnapshot().account?.readSerial).toBeLessThanOrEqual(fill.after);
    expect(standing(store)).toEqual([fill]);
    expect(knownQty(STRIKE, store.getSnapshot().account?.binaries, standing(store))).toBe(fixedFromInt(-5));
  });

  it("keeps another account's fill when the account in use is read", async () => {
    const { reads, store } = await setup();
    reads.owned = true;
    await store.refresh(true);
    const fill = await placeBet(store, BUY, "bet");
    chooseAccount(store, SUB);
    await store.refresh(true);
    expect(actingAddress(store.getSnapshot())).toBe(SUB);
    expect(store.bets.fills()).toEqual([fill]);
  });
});

describe("the account read", () => {
  it("refuses an answer that started before the read on screen, as a read outside the refresh queue can land", async () => {
    const { reads, store } = await setup();
    reads.mode = "hold";
    const first = loadAccount(store, true);
    await vi.waitFor(() => expect(reads.held).toHaveLength(1));
    const older = store.bets.started;
    reads.mode = "answer";
    await loadAccount(store, true);
    const newer = store.getSnapshot().account?.readSerial;
    expect(newer).toBeGreaterThan(older);
    reads.held.forEach((open) => open());
    await first;
    expect(store.getSnapshot().account?.readSerial).toBe(newer);
  });
});

describe("an order that may have run but gave no answer", () => {
  it.each([
    ["no answer", new EngineError(0, "The server did not respond.")],
    ["an answer that did not verify", new UntrustedError("The server's answer could not be verified.")],
  ])("holds its question after %s until a read started after the attempt shows the account", async (_case, error) => {
    const { client, reads, store } = await setup();
    client.answer = () => {
      throw error;
    };
    reads.mode = "fail";
    expect(await placeBet(store, BUY, "bet")).toBeNull();
    expect(store.bets.fills()).toEqual([{ account: ME, market: STRIKE, held: null, seq: null, after: expect.any(Number) }]);
    await store.refresh(true);
    // Neither side is offered while what the account holds there is not known (`sideOffer`).
    expect(knownQty(STRIKE, store.getSnapshot().account?.binaries, standing(store))).toBeNull();
    reads.mode = "answer";
    await store.refresh(true);
    expect(store.bets.fills()).toEqual([]);
  });

  it("holds nothing after a refusal the node signed, which says the order did not run", async () => {
    const { client, store } = await setup();
    client.answer = () => {
      throw new EngineError(400, "the request's expiry has passed");
    };
    expect(await placeBet(store, BUY, "bet")).toBeNull();
    expect(store.bets.fills()).toEqual([]);
  });
});
