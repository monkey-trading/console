/** Tests for the mock's senior notes: the engine's checks in its order, par subscriptions, the coupon at each staking period's end, redemptions paid in order at a note's value, and what the notes leave out of a distribution. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, fixedFromWire, fixedToWire } from "../fixed";
import { MOCK_NOTE_TERMS } from "./notes-state";
import { EPOCH_MS } from "./monkey-state";
import { holdingOf, noteValue, notesView } from "./notes";
import { auth, funded, ME } from "./test-helpers";
import type { MockNode } from "./index";

const subscribe = (node: MockNode, amount: string) => node.client.notes.subscribe({ account: ME, amount, auth: auth(node) });
const redeem = (node: MockNode, amount: string, whole = false) => node.client.notes.redeem({ account: ME, amount, whole, auth: auth(node) });
const types = (result: { events: { type: string }[] }) => result.events.map((event) => event.type);

describe("the mock's senior notes", () => {
  it("subscribes withdrawable cash at par, into a claim worth its full value, and counts it in the notes' totals", async () => {
    const node = await funded(1_000);
    const before = node.client.state.account(ME).balance;
    const result = await subscribe(node, "400");
    expect(result.events).toEqual([{ type: "notes_subscribed", account: ME, amount: "400", claim: "400" }]);
    expect(node.client.state.account(ME).balance).toBe(before - fixedFromInt(400));
    expect(holdingOf(node.client.state, ME)).toEqual({ claim: "400", accrued_to: node.client.state.now, value: "400", redeeming: "0" });
    const view = notesView(node.client.state);
    expect(view).toMatchObject({ terms: MOCK_NOTE_TERMS, claims: "400", value: "1", notes_value: "400", holders: 1, queued: 0 });
    expect(fixedFromWire(view.available)).toBe(fixedFromWire(view.capacity) - fixedFromInt(400));
  });

  it("refuses as the engine does, one rule at a time and in its order when a request breaks several: under 10 before the cash, the cash before the notes being closed", async () => {
    const node = await funded(1_000);
    expect(await subscribe(node, "9")).toMatchObject({ events: [{ type: "notes_rejected", reason: { kind: "notes_refused", reason: "a subscription is at least 10 USD" } }] });
    expect((await subscribe(node, "5000")).events[0]).toMatchObject({ type: "notes_rejected", reason: { kind: "insufficient_funds" } });
    node.client.state.notes.terms = { ...MOCK_NOTE_TERMS, coverage_bps: 0 };
    expect((await subscribe(node, "9")).events[0]).toMatchObject({ reason: { reason: "a subscription is at least 10 USD" } });
    expect((await subscribe(node, "5000")).events[0]).toMatchObject({ reason: { kind: "insufficient_funds" } });
    expect((await subscribe(node, "100")).events[0]).toMatchObject({ reason: { kind: "notes_refused", reason: "the senior notes are closed" } });
    node.client.state.notes.terms = MOCK_NOTE_TERMS;
    await subscribe(node, "100");
    await redeem(node, "50");
    expect((await subscribe(node, "100")).events[0]).toMatchObject({ reason: { kind: "notes_refused", reason: "a redemption of the account's notes is queued" } });
  });

  it("refuses a subscription past the capacity, naming it, and none is left below the staking floor", async () => {
    const node = await funded(1_000);
    node.client.state.houseCash = fixedFromInt(1_000_000);
    const refused = (await subscribe(node, "100")).events[0];
    expect(refused).toMatchObject({ type: "notes_rejected", reason: { kind: "notes_refused", reason: "the notes' claims would pass their capacity, 0 USD" } });
    expect(notesView(node.client.state).available).toBe("0");
  });

  it("accrues the coupon with the volume tier's boost at the end of each staking period, rounded down, and says so", async () => {
    const node = await funded(1_000);
    await subscribe(node, "1000");
    const { state } = node.client;
    const start = state.now;
    const until = state.monkey.startMs + (Math.floor((start - state.monkey.startMs) / EPOCH_MS) + 1) * EPOCH_MS;
    node.client.tick(until + 1);
    const accrued = state.log.at(-1)?.events.find((event) => event.type === "notes_accrued");
    // 5% a year at tier 0, from the subscription to the period's end.
    const expected = (fixedFromInt(1_000) * 500n * 10_000n * BigInt(until - start)) / (100_000_000n * BigInt(365 * 86_400_000));
    expect(accrued).toMatchObject({ type: "notes_accrued", until, accrued: fixedToWire(expected) });
    expect(holdingOf(state, ME)).toMatchObject({ claim: fixedToWire(fixedFromInt(1_000) + expected), accrued_to: until });
  });

  it("raises the coupon by the boost of the holder's tier, a tier past the list taking its last", async () => {
    const node = await funded(1_000);
    await subscribe(node, "1000");
    const { state } = node.client;
    state.notes.terms = { ...MOCK_NOTE_TERMS, tier_boosts_bps: [2_000] };
    const start = state.now;
    const until = state.monkey.startMs + (Math.floor((start - state.monkey.startMs) / EPOCH_MS) + 1) * EPOCH_MS;
    node.client.tick(until + 1);
    // 5% a year raised by 20% of itself is 6% a year.
    const expected = (fixedFromInt(1_000) * 500n * 12_000n * BigInt(until - start)) / (100_000_000n * BigInt(365 * 86_400_000));
    expect(holdingOf(state, ME)?.claim).toBe(fixedToWire(fixedFromInt(1_000) + expected));
  });

  it("accrues at the tier the holder had at the staking period's end, not at the tick that processes it", async () => {
    const node = await funded(1_000);
    await subscribe(node, "1000");
    const { state } = node.client;
    const start = state.now;
    const until = state.monkey.startMs + (Math.floor((start - state.monkey.startMs) / EPOCH_MS) + 1) * EPOCH_MS;
    // Tier 1 takes volume on two days: yesterday's counts at both times, and today's counts only a moment after the period ends.
    const book = state.account(ME).volume;
    book.days.set(Math.floor(start / 86_400_000) - 1, fixedFromInt(1_000_000_000_000));
    book.opening.set(1, [{ maturesAt: until + 1, qty: fixedFromInt(1), notional: fixedFromInt(1_000_000_000_000) }]);
    node.client.tick(until + 2);
    const expected = (fixedFromInt(1_000) * 500n * 10_000n * BigInt(until - start)) / (100_000_000n * BigInt(365 * 86_400_000));
    expect(holdingOf(state, ME)?.claim).toBe(fixedToWire(fixedFromInt(1_000) + expected));
  });

  it("takes the whole claim for an amount of at least the claim even when the request does not say so, and names it whole in the queue", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    expect((await redeem(node, "500")).events[0]).toMatchObject({ type: "notes_redemption_queued", amount: "500" });
    expect(notesView(node.client.state).queue[0]).toMatchObject({ amount: "500", whole: true });
  });

  it("leaves a due redemption waiting, with the queue behind it, while the house's cash does not cover it, and pays it once it does", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    await redeem(node, "500", true);
    const { state } = node.client;
    state.now += MOCK_NOTE_TERMS.redemption_notice_ms;
    // The house's net asset value covers the claim through a client's unrealised loss, but its cash does not: the redemption waits for cash.
    const cash = state.houseCash;
    state.houseCash = fixedFromInt(100);
    state.account(ME).balance = fixedFromInt(1_000_000);
    state.account(ME).positions.set(1, { qty: fixedFromInt(1), entry: (state.markets.get(1)?.mid ?? 0n) + fixedFromInt(1_000), openedAt: state.now });
    node.client.tick(state.now + 1_000);
    expect(state.notes.queue).toHaveLength(1);
    expect(state.log.flatMap((message) => message.events).some((event) => event.type === "notes_redeemed")).toBe(false);
    state.houseCash = cash;
    node.client.tick(state.now + 1_000);
    expect(state.notes.queue).toHaveLength(0);
    expect(state.log.flatMap((message) => message.events).filter((event) => event.type === "notes_redeemed")).toHaveLength(1);
  });

  it("queues a redemption after the notice and refuses a second from the same account", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    const asked = node.client.state.now;
    const queued = (await redeem(node, "100")).events[0];
    expect(queued).toMatchObject({ type: "notes_redemption_queued", ticket: 0, amount: "100", due: asked + MOCK_NOTE_TERMS.redemption_notice_ms });
    expect(holdingOf(node.client.state, ME)?.redeeming).toBe("100");
    expect((await redeem(node, "50")).events[0]).toMatchObject({ reason: { reason: "a redemption of the account's notes is already queued" } });
    expect(notesView(node.client.state).queue).toEqual([{ ticket: 0, account: ME, amount: "100", due: asked + MOCK_NOTE_TERMS.redemption_notice_ms, whole: false }]);
  });

  it("makes a redemption due no earlier than the one before it, though the notice has been shortened since", async () => {
    const node = await funded(1_000);
    const { state } = node.client;
    const OTHER = "0xabc0000000000000000000000000000000000002";
    state.credited.add(OTHER);
    state.notes.holdings.set(OTHER, { claim: fixedFromInt(300), accruedTo: state.now, redeeming: 0n });
    await subscribe(node, "500");
    const first = (await redeem(node, "100")).events[0];
    state.notes.terms = { ...MOCK_NOTE_TERMS, redemption_notice_ms: 1_000 };
    const second = (await node.client.notes.redeem({ account: OTHER, amount: "100", whole: false, auth: { nonce: 0, expires_at: state.now + 60_000, signature: `0x${"ab".repeat(65)}` } })).events[0];
    if (first?.type !== "notes_redemption_queued" || second?.type !== "notes_redemption_queued") throw new Error("both redemptions are queued");
    expect(first.due).toBe(state.now + MOCK_NOTE_TERMS.redemption_notice_ms);
    expect(second).toMatchObject({ ticket: 1, due: first.due });
  });

  it("refuses a redemption by an account holding nothing, under 10 without being the whole claim, and of nothing", async () => {
    const node = await funded(1_000);
    expect((await redeem(node, "50")).events[0]).toMatchObject({ reason: { reason: "the account holds no notes" } });
    await subscribe(node, "100");
    expect((await redeem(node, "9")).events[0]).toMatchObject({ reason: { reason: "a redemption is at least 10 USD, or the whole claim" } });
    expect((await redeem(node, "0")).events[0]).toMatchObject({ reason: { reason: "a redemption names an amount above nothing and in range" } });
    expect(types(await redeem(node, "100", true))).toEqual(["notes_redemption_queued"]);
  });

  it("checks a redemption's amount against the input limit before it reads the whole-holding flag, as the engine does", async () => {
    const node = await funded(1_000);
    await subscribe(node, "100");
    const refusal = { reason: { reason: "a redemption names an amount above nothing and in range" } };
    expect((await redeem(node, "1000000001", true)).events[0]).toMatchObject(refusal);
    expect(types(await redeem(node, "1000000000", true))).toEqual(["notes_redemption_queued"]);
  });

  it("pays a due redemption at a note's value, into the balance, and ends a holding it takes whole", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    await redeem(node, "500", true);
    const balance = node.client.state.account(ME).balance;
    node.client.tick(node.client.state.now + 4_000);
    expect(node.client.state.notes.queue).toHaveLength(1);
    node.client.state.now += MOCK_NOTE_TERMS.redemption_notice_ms;
    node.client.tick(node.client.state.now + 1_000);
    const paid = node.client.state.log.flatMap((message) => message.events).find((event) => event.type === "notes_redeemed");
    expect(paid).toMatchObject({ type: "notes_redeemed", ticket: 0, value: "1", claim: "0" });
    expect(node.client.state.account(ME).balance).toBeGreaterThan(balance + fixedFromInt(499));
    expect(holdingOf(node.client.state, ME)).toBeUndefined();
    expect(notesView(node.client.state).queue).toEqual([]);
  });

  it("writes the notes down only once the house's own equity is gone, pro rata, and pays a redemption nothing at a value of zero", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    const { state } = node.client;
    state.houseCash = fixedFromInt(250);
    expect(noteValue(state)).toBe(fixedFromInt(1) / 2n);
    expect(holdingOf(state, ME)).toMatchObject({ claim: "500", value: "250" });
    state.houseCash = -fixedFromInt(5);
    expect(noteValue(state)).toBe(0n);
    await redeem(node, "500", true);
    const balance = state.account(ME).balance;
    state.now += MOCK_NOTE_TERMS.redemption_notice_ms;
    state.houseCash = 0n;
    node.client.tick(state.now + 1_000);
    expect(state.log.flatMap((message) => message.events).find((event) => event.type === "notes_redeemed")).toMatchObject({ value: "0", paid: "0", claim: "0" });
    expect(state.account(ME).balance).toBe(balance);
    expect(holdingOf(state, ME)).toBeUndefined();
  });

  it("removes an account's holding and queued redemption when the account is reset, so nothing is paid into the account that follows", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    await redeem(node, "100");
    node.controls.resetAccount(ME);
    expect(node.client.state.notes.holdings.has(ME)).toBe(false);
    expect(notesView(node.client.state)).toMatchObject({ claims: "0", holders: 0, queued: 0, queue: [] });
    expect(holdingOf(node.client.state, ME)).toBeUndefined();
  });

  it("leaves a holding as it was when a request is refused: the coupon is committed only for an accepted one", async () => {
    const node = await funded(1_000);
    await subscribe(node, "500");
    const { state } = node.client;
    const before = { ...state.notes.holdings.get(ME.toLowerCase()) };
    // Half a staking period on, a subscription past the capacity and a redemption under 10 USDC are refused.
    state.now += EPOCH_MS / 2;
    state.houseCash = fixedFromInt(1_000);
    expect((await subscribe(node, "100")).events[0]).toMatchObject({ type: "notes_rejected", reason: { reason: expect.stringContaining("pass their capacity") } });
    expect((await redeem(node, "5")).events[0]).toMatchObject({ type: "notes_rejected", reason: { reason: "a redemption is at least 10 USD, or the whole claim" } });
    expect({ ...state.notes.holdings.get(ME.toLowerCase()) }).toEqual(before);
    // An accepted request commits it.
    state.houseCash = 20_000_000n * 1_000_000_000n;
    await subscribe(node, "100");
    const subscribed = state.notes.holdings.get(ME.toLowerCase());
    expect(subscribed?.accruedTo).toBe(state.now);
    expect(subscribed?.claim).toBeGreaterThan((before.claim ?? 0n) + fixedFromInt(100));
    state.now += 1_000;
    await redeem(node, "100");
    expect(state.notes.holdings.get(ME.toLowerCase())?.accruedTo).toBe(state.now);
    expect(state.notes.holdings.get(ME.toLowerCase())?.claim).toBeGreaterThan(before.claim ?? 0n);
  });

  it("refuses a session key's request, as it moves no funds", async () => {
    const node = await funded(1_000);
    const { state } = node.client;
    state.sessionKeys.set(ME, new Map([["0xdddd000000000000000000000000000000000001", { expiresAt: state.now + 60_000, revoked: false }]]));
    state.sessionKeyNonces.set("0xdddd000000000000000000000000000000000001", 7);
    const result = await node.client.notes.subscribe({ account: ME, amount: "100", auth: { nonce: 7, expires_at: state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });
    expect(result.events[0]).toMatchObject({ type: "notes_rejected", reason: { kind: "session_key_scope" } });
  });
});
