/**
 * Tests that every error a Buy can put on the bets page stays within an error's three sentences where its question is not on screen and
 * a sentence naming the question leads it (`lastOrderOn`): each refusal the engine gives a bet order, and each failure of sending one.
 */

import { describe, expect, it } from "vitest";

import { betQuestion, lastOrderOn, SAYINGS } from "../bet-words";
import type { AccessReject } from "../engine/access-types";
import { EngineError, type ActionResult } from "../engine/client";
import vectors from "../engine/eip712-vectors.json";
import { UntrustedError } from "../engine/trust-errors";
import type { Reject } from "../engine/types";
import { fixedFromInt, parseFixed } from "../fixed";
import { placeBet, type BetRequest } from "./bet-actions";
import { keyed } from "./live-kit";
import type { ConsoleStore } from "./store";

const ME = vectors.account;
const STRIKE = 1_073_741_830;
const BUY: BetRequest = { market: STRIKE, contracts: fixedFromInt(5), order: { side: "buy", quoted: parseFixed("0.6") ?? 0n, maxSlippageBps: 25 }, sellBack: false, summary: "buy 5 Yes contracts at $0.600 each on whether BTC will settle at or above $100,000 at 08:00 UTC on 7 December" };
const QUESTION = betQuestion("BTC-USD", fixedFromInt(100_000), Date.UTC(2026, 11, 7, 8));

/** The sentences of `text`, the quoted question counting as a word. */
const sentences = (text: string): number => (text.replace(/“[^”]*”/g, "Q").match(/[.!?](?=\s|$)/g) ?? []).length;

/** The engine's reasons for refusing a bet (`engine_core::binary`), one or more for each of the page's sayings, and one it does not know. */
const BET_REASONS = [
  "past the cut-off: nothing trades until settlement", "the volatility level is stale", "no volatility level has been set", "the series' model is gone",
  "the underlying has no index", "no quote: SpreadTooWide", "the quote moved past the bound", "a sell does not turn yes into no, nor a buy no into yes: close first",
  "only a reduction is taken", "the price is more than the account's withdrawable cash", "the strike's payout ceiling is reached", "the strike's share of the house's capital is reached",
  "the expiry's share of the house's capital is reached", "a binary is bought in whole contracts of at least one", "a binary takes market orders only", "something new",
];
/** Every screening refusal, so a new one is a type error here. */
const ACCESS: Record<AccessReject, true> = {
  united_states: true, sanctioned_jurisdiction: true, eligibility_required: true, already_attested: true, jurisdiction_unknown: true, account_sanctioned: true,
  account_unknown: true, payer_sanctioned: true, payer_unknown: true, payer_missing: true, deposit_held: true, deposit_pending: true, protocol_inactive: true,
  policy_missing: true, evidence_missing: true, source_not_configured: true, peer_unknown: true, source_unavailable: true, source_invalid: true,
  evidence_mismatch: true, evidence_stale: true, screening_capacity: true,
};
/** Every refusal the engine gives a bet order (`Engine::place_order`): its authorisation, its screening, an account never credited, and the binary rules. */
const REFUSALS: Reject[] = [
  { kind: "invalid_signature" }, { kind: "missing_signature" }, { kind: "invalid_nonce", expected: 7 }, { kind: "expired", expires_at: 1_792_540_800_000 },
  { kind: "expiry_too_far", latest: 1_792_540_800_000 }, { kind: "session_key_scope" }, { kind: "invalid_session_key" },
  ...(Object.keys(ACCESS) as AccessReject[]).map((reason): Reject => ({ kind: "access", reason })),
  { kind: "invalid_order", reason: "account has never been credited" },
  ...BET_REASONS.map((reason): Reject => ({ kind: "binary_unavailable", reason })),
];

/** What the Buy's error says on the page, once it has been sent to a node that answers as `answer` does. */
async function said(answer: (store: ConsoleStore) => ActionResult, before: (store: ConsoleStore) => void = () => {}): Promise<string | undefined> {
  const { client, store } = await keyed();
  before(store);
  client.credited = true;
  client.answer = () => answer(store);
  await placeBet(store, BUY, "bet");
  const notice = store.getSnapshot().notices.bet;
  return notice?.tone === "error" ? notice.text : undefined;
}

/** Asserts `text`, said where its question is not on screen, is within an error's three sentences. */
function short(text: string | undefined): void {
  expect(text).toBeDefined();
  const named = lastOrderOn(QUESTION, text ?? "");
  expect(sentences(text ?? ""), text).toBeLessThanOrEqual(2);
  expect(sentences(named), named).toBeLessThanOrEqual(3);
}

describe("a Buy's error where its question is not on screen", () => {
  it("lists a reason for each of the page's sayings of the binary rules", () => {
    for (const [pattern] of SAYINGS) expect(BET_REASONS.some((reason) => pattern.test(reason)), String(pattern)).toBe(true);
  });

  it.each(REFUSALS.map((reason) => [JSON.stringify(reason), reason] as const))("is within three sentences for the engine's refusal %s", async (_name, reason) => {
    short(await said(() => ({ seq: 5, events: [{ type: "order_rejected", account: ME, client_id: 1, reason }] })));
  });

  const again = new EngineError(409, "the request was refused with no reason; it may be sent again");
  again.sendAgain = true;
  const tier = new EngineError(429, "too many requests");
  tier.tierLimit = { tier: 1, requestsPerSecond: 5 };
  it.each([
    ["no answer", new EngineError(0, "The server did not respond.")],
    ["an unreadable answer", new EngineError(0, "The server's response to your request could not be read.")],
    ["an answer that could not be read", new UntrustedError("The server's response could not be read.")],
    ["an unsigned answer", new UntrustedError("The server's response (HTTP 200) was not signed by the verified server, so it was rejected.")],
    ["an answer refused for the device's clock", new UntrustedError("Your device clock differs from the server's time by 12 seconds, so the server's response was rejected. Correct the clock and reload the page.")],
    ["a server not yet verified", new UntrustedError("The server has not yet been verified.")],
    ["too many requests", new EngineError(429, "too many requests")],
    ["too many requests for the volume tier", tier],
    ["a refusal with no reason that was sent again", again],
    ["a nonce another request took", new EngineError(409, "invalid nonce", { kind: "invalid_nonce", expected: 7 })],
  ])("is within three sentences after %s", async (_name, error) => {
    short(await said(() => {
      throw error;
    }));
  });

  it("is within three sentences when the browser's trading session changed while the order was sent", async () => {
    const text = await said((store) => {
      store.sessionKey = null;
      throw new EngineError(401, "session key revoked");
    });
    expect(text).toMatch(/^This browser's trading session changed/);
    short(text);
  });

  it.each([
    ["no wallet is connected", (store: ConsoleStore) => { store.liveWallet = null; }],
    ["the account is viewed read-only", (store: ConsoleStore) => { const { wallet } = store.getSnapshot(); if (wallet !== null) store.patch({ wallet: { ...wallet, readOnly: true } }); }],
  ])("is within three sentences when %s", async (_name, before) => {
    short(await said(() => ({ seq: 5, events: [] }), before));
  });

  it("says the no-answer warning in the same sentence as what happened", async () => {
    expect(await said(() => {
      throw new EngineError(0, "The server did not respond.");
    })).toBe("The server did not respond, and the request may still have been executed, so check your positions, orders, withdrawals and history before you try again.");
  });
});
