/** Tests for the senior notes requests against a live client, with a test wallet over a fixed key: the wallet signs each request itself, as a withdrawal is signed. */

import { afterEach, describe, expect, it, vi } from "vitest";

import vectors from "../engine/eip712-vectors.json";
import { redeemNotesTypedData, requestDomain, subscribeNotesTypedData } from "../engine/eip712";
import type { NotesRequest, NotesView } from "../engine/notes-types";
import { enclaveOf } from "../engine/attestation";
import { ACCOUNT } from "../engine/wallet-kit";
import { fixedFromInt, fixedFromWire } from "../fixed";
import { connected, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { notesFeed } from "./notes-feed";
import { redeemNotes, subscribeNotes } from "./notes-actions";
import { REQUEST_TTL_MS } from "./actions";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
const VIEW: NotesView = {
  terms: { coupon_bps: 500, tier_boosts_bps: [], coverage_bps: 30_000, redemption_notice_ms: 2_419_200_000, cut_notice_ms: 3_024_000_000 },
  claims: "0", value: "1", notes_value: "0", nav: "1000", junior_nav: "1000", capacity: "3000", available: "3000", holders: 0, queued: 0, queue: [],
};

afterEach(() => vi.useRealTimers());

describe("subscribing to the senior notes", () => {
  it("asks the wallet to sign the subscription itself and posts it with that signature", async () => {
    const { client, provider, store } = await connected();
    expect(await subscribeNotes(store, fixedFromInt(250))).toBe(true);
    const posted = client.posted.at(-1);
    expect(posted?.route).toBe("notes_subscribe");
    const body = posted?.body as NotesRequest;
    expect(body).toMatchObject({ account: ACCOUNT, amount: "250", auth: { nonce: 4, expires_at: NODE_TIME + REQUEST_TTL_MS } });
    expect(body.whole).toBeUndefined();
    expect(await signerOf(subscribeNotesTypedData(DOMAIN, ACCOUNT, "250", TERMS), body.auth?.signature)).toBe(ACCOUNT);
    expect(provider.calls.filter((c) => c.method === "eth_signTypedData_v4")).toHaveLength(1);
  });

  it("puts the engine's refusal at the control in plain words, and starts the console's reads again", async () => {
    const { client, store } = await connected();
    client.answer = (posted) => ({ seq: 1, events: [{ type: "notes_rejected", account: ACCOUNT, amount: (posted.body as NotesRequest).amount, reason: { kind: "notes_refused", reason: "the notes' claims would pass their capacity, 1000 USD" } }] });
    const reads = client.marketReads;
    expect(await subscribeNotes(store, fixedFromInt(5_000))).toBe(false);
    expect(store.getSnapshot().notices.notesSubscribe).toMatchObject({ tone: "error", text: "This subscription was not accepted. It would take the notes above their capacity of $1,000.00. Please subscribe a smaller amount." });
    expect(store.getSnapshot().notices.notesRedeem).toBeUndefined();
    expect(client.marketReads).toBeGreaterThan(reads);
  });

  it("says what a subscription may use when the cash is short, not what a withdrawal may", async () => {
    const { client, store } = await connected();
    client.answer = () => ({ seq: 1, events: [{ type: "notes_rejected", account: ACCOUNT, amount: "5000", reason: { kind: "insufficient_funds", available: "120.5" } }] });
    await subscribeNotes(store, fixedFromInt(5_000));
    expect(store.getSnapshot().notices.notesSubscribe?.text).toBe("Insufficient funds. You can subscribe at most $120.50 at the moment, which is the cash you could withdraw.");
  });
});

describe("redeeming senior notes", () => {
  it("signs the whole flag the request carries, so a part and the whole claim are different requests", async () => {
    const { client, store } = await connected();
    expect(await redeemNotes(store, fixedFromInt(100), false)).toBe(true);
    expect(await redeemNotes(store, fixedFromWire("1234.5"), true)).toBe(true);
    const [part, whole] = client.posted.filter((p) => p.route === "notes_redeem").map((p) => p.body as NotesRequest);
    expect(part).toMatchObject({ amount: "100", whole: false });
    expect(whole).toMatchObject({ amount: "1234.5", whole: true });
    expect(await signerOf(redeemNotesTypedData(DOMAIN, ACCOUNT, "100", false, TERMS), part?.auth?.signature)).toBe(ACCOUNT);
    expect(await signerOf(redeemNotesTypedData(DOMAIN, ACCOUNT, "100", true, TERMS), part?.auth?.signature)).not.toBe(ACCOUNT);
    expect(await signerOf(redeemNotesTypedData(DOMAIN, ACCOUNT, "1234.5", true, TERMS), whole?.auth?.signature)).toBe(ACCOUNT);
    expect(await signerOf(redeemNotesTypedData(DOMAIN, ACCOUNT, "1234.5", false, TERMS), whole?.auth?.signature)).not.toBe(ACCOUNT);
  });

  it("shows a refused redemption at the redemption control, not at the subscription's", async () => {
    const { client, store } = await connected();
    client.answer = () => ({ seq: 1, events: [{ type: "notes_rejected", account: ACCOUNT, amount: "100", reason: { kind: "notes_refused", reason: "a redemption of the account's notes is already queued" } }] });
    expect(await redeemNotes(store, fixedFromInt(100), false)).toBe(false);
    expect(store.getSnapshot().notices.notesRedeem?.text).toMatch(/^A redemption of your notes is already waiting to be paid\./);
    expect(store.getSnapshot().notices.notesSubscribe).toBeUndefined();
  });
});

describe("the notes the page follows", () => {
  it("are read again as soon as a request is answered, whether it was taken or refused, and not before that", async () => {
    const { client, store } = await connected();
    client.notesView = VIEW;
    vi.useFakeTimers();
    store.houseStats.setOpen(true);
    store.houseStats.follow(notesFeed(store, enclaveOf(store.getSnapshot().attestation)));
    await vi.advanceTimersByTimeAsync(0);
    expect(client.notesReads).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(client.notesReads).toBe(1);
    await subscribeNotes(store, fixedFromInt(250));
    await vi.advanceTimersByTimeAsync(0);
    expect(client.notesReads).toBe(2);
    client.answer = () => ({ seq: 1, events: [{ type: "notes_rejected", account: ACCOUNT, amount: "5", reason: { kind: "notes_refused", reason: "the senior notes are closed" } }] });
    await redeemNotes(store, fixedFromInt(5), false);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.notesReads).toBe(3);
  });
});

describe("a request whose account is left before the answer", () => {
  it("shows nothing of the answer to the account that is connected now, and the form is not held for the reads that follow", async () => {
    const { client, store } = await connected();
    client.answer = () => {
      store.setWallet({ address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", label: "Another wallet" });
      return { seq: 1, events: [{ type: "notes_rejected", account: ACCOUNT, amount: "100", reason: { kind: "notes_refused", reason: "a redemption of the account's notes is already queued" } }] };
    };
    expect(await redeemNotes(store, fixedFromInt(100), false)).toBe(false);
    expect(store.getSnapshot().notices.notesRedeem).toBeUndefined();
  });

  it("settles without waiting for a console read that is still running", async () => {
    const { client, store } = await connected();
    let release: () => void = () => undefined;
    client.markets = () => new Promise((resolve) => { release = () => resolve([]); });
    // A read already running, which later ticks would keep asking to run again, must not hold the form.
    void store.refresh(true);
    expect(await subscribeNotes(store, fixedFromInt(250))).toBe(true);
    release();
  });
});
