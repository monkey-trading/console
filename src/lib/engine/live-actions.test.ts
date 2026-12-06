/** Tests for the live client's signed actions: the request it posts, the signed answer it accepts, and the refusals it reports. */

import { describe, expect, it } from "vitest";

import { EngineError } from "./client";
import { LiveEngineClient } from "./live";
import { setup } from "./live-setup";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, OPERATOR_CLAIM, settle } from "./test-kit";
import { VECTORS, vectorResponse } from "./test-vectors";
import type { OrderRequest, SignedWithdrawal } from "./types";
import { SignatureError } from "./trust";

const conflict = vectorResponse("nonce conflict");
const ACCOUNT = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

/** A client whose verifier accepts every answer, over a node whose routes the test sets. */
function accepting(sockets: FakeSocket[] = []) {
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const scheduler = new FakeScheduler();
  const client = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: conflict.vault, heartbeatMs: 5_000,
    loadVerifier: async () => acceptAll, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    scheduler, monotonicMs: () => 0, nowMs: () => 1_000, challenge: () => "ab".repeat(32),
  });
  const reply = (path: string, status: number, body: unknown, seq = 9) => node.signed(path, () => ({ status, body: JSON.stringify(body), signature: "0x00", timeMs: 1_000, seq }));
  return { node, client, reply, scheduler };
}

describe("signed actions", () => {
  it("reads a signed 409 as the nonce the node expects, verified for the exact request posted", async () => {
    const { node, client } = setup({ challenge: conflict.challenge, nowMs: conflict.time_ms });
    node.signed("/v1/orders", () => ({ status: conflict.status, body: conflict.body, signature: conflict.signature, pqSignature: conflict.pq_signature, timeMs: conflict.time_ms, seq: conflict.head_seq }));
    // The same keys in the same order as the vector's body, so the bytes posted are the bytes it signed over.
    const request = JSON.parse(conflict.request_body) as OrderRequest;
    const refusal = await client.placeOrder(request).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(EngineError);
    expect(refusal).toMatchObject({ status: 409, reject: { kind: "invalid_nonce", expected: 7 } });
    expect(node.posts).toEqual([{ path: "/v1/orders", method: "POST", contentType: "application/json", body: conflict.request_body }]);
  });

  it("refuses a signed answer that was made for another request body", async () => {
    const { node, client } = setup({ challenge: conflict.challenge, nowMs: conflict.time_ms });
    node.signed("/v1/orders", () => ({ status: conflict.status, body: conflict.body, signature: conflict.signature, pqSignature: conflict.pq_signature, timeMs: conflict.time_ms, seq: conflict.head_seq }));
    const request = { ...(JSON.parse(conflict.request_body) as OrderRequest), client_id: 2 };
    await expect(client.placeOrder(request)).rejects.toBeInstanceOf(SignatureError);
  });

  it.each([
    ["placeOrder", "/v1/orders"],
    ["placeOco", "/v1/orders/oco"],
    ["cancelOrder", "/v1/orders/cancel"],
    ["cancelAll", "/v1/orders/cancel-all"],
    ["closeAll", "/v1/positions/close-all"],
    ["withdraw", "/v1/withdrawals"],
    ["attestEligibility", "/v1/eligibility"],
  ] as const)("%s posts the request to %s and returns the events with the seq the node signed", async (method, path) => {
    const { node, client, reply } = accepting();
    const events = [{ type: "order_accepted", account: ACCOUNT, client_id: 1, order_id: 4 }];
    reply(path, 200, events, 77);
    const request = { account: ACCOUNT, marker: method };
    // Each action posts its request as given; the shape does not matter to the transport.
    await expect(client[method](request as never)).resolves.toEqual({ seq: 77, events });
    expect(node.posts[0]).toEqual({ path, method: "POST", contentType: "application/json", body: JSON.stringify(request) });
  });

  it("reports a signed 401 as the engine's signature refusal and a 403 with a reason as an access refusal", async () => {
    const { client, reply } = accepting();
    reply("/v1/orders", 401, { error: "invalid signature" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 401, reject: { kind: "invalid_signature" } });
    reply("/v1/orders", 401, { error: "missing signature" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 401, reject: { kind: "missing_signature" } });
    reply("/v1/eligibility", 403, { error: "access refused", reason: "united_states" });
    await expect(client.attestEligibility({} as never)).rejects.toMatchObject({ status: 403, reject: { kind: "access", reason: "united_states" } });
    reply("/v1/eligibility", 403, { error: "a never-credited account declares only once a deposit for it is pending" });
    await expect(client.attestEligibility({} as never)).rejects.toMatchObject({ status: 403, reject: null, message: "a never-credited account declares only once a deposit for it is pending" });
  });

  it("reads a signed 429 that names the account's volume tier and its rate, and one that names neither as a plain limit", async () => {
    const { client, reply } = accepting();
    reply("/v1/orders", 429, { error: "rate limited", tier: 1, requests_per_second: 5 });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 429, reject: null, tierLimit: { tier: 1, requestsPerSecond: 5 } });
    reply("/v1/orders", 429, { error: "rate limited" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 429, tierLimit: null });
    reply("/v1/orders", 429, { error: "rate limited", tier: "one", requests_per_second: 5 });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 429, tierLimit: null });
  });

  it("reads the screening step's refusals before the log, and leaves a nonce conflict and an unrelated 503 alone", async () => {
    const { client, reply } = accepting();
    reply("/v1/orders", 503, { error: "screening is at capacity" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 503, screening: "busy" });
    reply("/v1/eligibility", 503, { error: "declaration screening is at capacity" });
    await expect(client.attestEligibility({} as never)).rejects.toMatchObject({ status: 503, screening: "busy" });
    reply("/v1/orders", 409, { error: "the same request is already being screened" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 409, screening: "duplicate", reject: null });
    reply("/v1/orders", 409, { error: "nonce", expected: 4 });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 409, screening: null, reject: { kind: "invalid_nonce", expected: 4 } });
    reply("/v1/orders", 503, { error: "history is catching up with the log" });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 503, screening: null });
  });

  it("reads a signed 404 from a node without the batch routes as an engine error with no refusal kind", async () => {
    const { node, client } = accepting();
    // An older node's router answers an unknown route with an empty signed 404.
    node.signed("/v1/positions/close-all", () => ({ status: 404, body: "", signature: "0x00", timeMs: 1_000, seq: 9 }));
    await expect(client.closeAll({ account: ACCOUNT, closes: [{ market: 1, quoted: "1" }] })).rejects.toMatchObject({ status: 404, reject: null, message: "The server returned an error (HTTP 404)." });
  });

  it("refuses a 2xx action answer that is not a list of events", async () => {
    const { client, reply } = accepting();
    reply("/v1/withdrawals", 200, { status: "queued" });
    await expect(client.withdraw({} as never)).rejects.toThrow("response to your request could not be read");
  });

  it("posts a reissue to the payout's route and reads the nonce with the node's signed time", async () => {
    const { node, client, reply } = accepting();
    reply(`/v1/accounts/${ACCOUNT}/withdrawals/3/reissue`, 200, { status: "queued", resend_after_restart: true });
    await client.reissue(ACCOUNT, 3, { replaces_expires_at: 90, signature: "0x11" });
    expect(node.posts[0]?.body).toBe('{"replaces_expires_at":90,"signature":"0x11"}');
    reply(`/v1/accounts/${ACCOUNT}/nonce`, 200, { next_nonce: 5 });
    await expect(client.nonce(ACCOUNT)).resolves.toEqual({ next_nonce: 5, time_ms: 1_000 });
  });
});

describe("quotes and authorizations on the stream", () => {
  const quote = { type: "quote", account: ACCOUNT, market: 1, open: true, reduce_only: false, stress_level: 0, mark: "100", ask: [], bid: [], close: null };
  const frame = (n: number, msg: object) => JSON.stringify({ v: 1, n, time: 1_000, msg: JSON.stringify(msg), sig: "0x00" });

  it("asks for the account's quotes once the socket opens, and reports each quote, authorization and checkpoint the node signs", async () => {
    const sockets: FakeSocket[] = [];
    const { client } = accepting(sockets);
    const seen: unknown[] = [];
    client.watch((event) => { if (event.type !== "feed" && event.type !== "attestation" && event.type !== "server") seen.push(event); });
    client.quotes({ account: ACCOUNT, markets: [1, 2] });
    client.subscribe(() => {});
    await settle();
    const socket = sockets[0];
    if (!socket) throw new Error("no socket");
    expect(socket.sent).toEqual([]);
    socket.open();
    expect(socket.sent).toEqual([JSON.stringify({ op: "quotes", account: ACCOUNT, markets: [1, 2] })]);
    const withdrawal: SignedWithdrawal & { type: string; offset: string } = { type: "withdrawal", offset: "9:0", account: ACCOUNT, amount: "10", nonce: 1, chain_id: 31337, vault: conflict.vault, signature: "0x22" };
    socket.receive(frame(0, quote));
    socket.receive(frame(1, { type: "quote_error", error: "account has never been credited" }));
    socket.receive(frame(2, withdrawal));
    socket.receive(frame(3, { type: "checkpoint", offset: "9:1", seq: 9 }));
    expect(seen).toEqual([{ type: "quote", quote }, { type: "quote_error", error: "account has never been credited" }, { type: "withdrawal", withdrawal }, { type: "checkpoint", seq: 9 }]);
    expect(socket.closed).toBe(false);
  });

  it("sends a changed request at once, not the same one twice, the same one again after the node refused it, and an empty list to end it", async () => {
    const sockets: FakeSocket[] = [];
    const { client } = accepting(sockets);
    client.subscribe(() => {});
    await settle();
    const socket = sockets[0];
    if (!socket) throw new Error("no socket");
    socket.open();
    const op = (markets: number[]) => JSON.stringify({ op: "quotes", account: ACCOUNT, markets });
    client.quotes({ account: ACCOUNT, markets: [1] });
    client.quotes({ account: ACCOUNT, markets: [1] });
    socket.receive(frame(0, { type: "quote_error", error: "account has never been credited" }));
    client.quotes({ account: ACCOUNT, markets: [1] });
    client.quotes({ account: ACCOUNT, markets: [1, 2] });
    client.quotes(null);
    expect(socket.sent).toEqual([op([1]), op([1]), op([1, 2]), op([])]);
  });
});

describe("a quote refusal that arrives late", () => {
  it("is asked again once when the page asked for the same quotes while the refusal was on its way, and not again after", async () => {
    const sockets: FakeSocket[] = [];
    const { client } = accepting(sockets);
    client.subscribe(() => {});
    await settle();
    const socket = sockets[0];
    if (!socket) throw new Error("no socket");
    socket.open();
    const op = JSON.stringify({ op: "quotes", account: ACCOUNT, markets: [1] });
    client.quotes({ account: ACCOUNT, markets: [1] });
    // The account is credited and the page asks again before the first refusal arrives.
    client.quotes({ account: ACCOUNT, markets: [1] });
    expect(socket.sent).toEqual([op]);
    socket.receive(JSON.stringify({ v: 1, n: 0, time: 1_000, msg: JSON.stringify({ type: "quote_error", error: "the account has never been credited" }), sig: "0x00" }));
    expect(socket.sent).toEqual([op, op]);
    socket.receive(JSON.stringify({ v: 1, n: 1, time: 1_000, msg: JSON.stringify({ type: "quote_error", error: "the account has never been credited" }), sig: "0x00" }));
    expect(socket.sent).toEqual([op, op]);
  });
});

describe("quotes across a reconnect", () => {
  it("asks a reconnected socket for the same quotes again once it opens", async () => {
    const sockets: FakeSocket[] = [];
    const { client, scheduler } = accepting(sockets);
    client.quotes({ account: ACCOUNT, markets: [1] });
    client.subscribe(() => {});
    await settle();
    sockets[0]?.open();
    sockets[0]?.drop("close");
    scheduler.advance(1_000);
    await settle();
    const next = sockets[1];
    if (!next) throw new Error("no second socket");
    expect(next.sent).toEqual([]);
    next.open();
    expect(next.sent).toEqual([JSON.stringify({ op: "quotes", account: ACCOUNT, markets: [1] })]);
  });
});

describe("reading an account's payouts", () => {
  const withdrawal: SignedWithdrawal = { account: ACCOUNT, amount: "40", nonce: 3, chain_id: 31337, vault: conflict.vault, signature: "0x22", approved_seq: 40, authorization: { signer: ACCOUNT, signer_epoch: 1, issued_at: 1, expires_at: 100, checkpoint_seq: 64, checkpoint_root: "0x33", siblings: [] } };

  it("reads a page of the account's unpaid approvals from the cursor, with the signed answer's shape", async () => {
    const { node, client, reply } = accepting();
    const page = { seq: 7, loaded: true, payouts: [{ nonce: 3, amount: "40", withdrawal }], next: 3 };
    reply(`/v1/accounts/${ACCOUNT}/payouts?limit=200`, 200, page);
    reply(`/v1/accounts/${ACCOUNT}/payouts?limit=50&after=3`, 200, { seq: 7, loaded: true, payouts: [], next: null });
    await expect(client.payouts(ACCOUNT, { limit: 200 })).resolves.toEqual(page);
    await expect(client.payouts(ACCOUNT, { limit: 50, after: 3 })).resolves.toEqual({ seq: 7, loaded: true, payouts: [], next: null });
    expect(node.requests.map((r) => r.path).filter((path) => path !== "/v1/attestation" && path !== OPERATOR_CLAIM)).toEqual([`/v1/accounts/${ACCOUNT}/payouts?limit=200`, `/v1/accounts/${ACCOUNT}/payouts?limit=50&after=3`]);
  });

  it("rejects with the node's 404 when it predates the route", async () => {
    const { client, reply } = accepting();
    reply(`/v1/accounts/${ACCOUNT}/payouts?limit=200`, 404, { error: "not found" });
    await expect(client.payouts(ACCOUNT, { limit: 200 })).rejects.toMatchObject({ status: 404 });
  });
});
