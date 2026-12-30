/** Tests for the answers the node gave a refused request before V123 and the 409 it gives from it: each reaches the console as the same typed refusal, and a refusal with no reason is sent again once. */

import { describe, expect, it } from "vitest";

import { EngineError } from "./client";
import { LiveEngineClient } from "./live";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket } from "./test-kit";
import { VECTORS, vectorResponse } from "./test-vectors";
import type { OrderRequest } from "./types";

const conflict = vectorResponse("nonce conflict");
const NO_REASON = "the request was refused with no reason; it may be sent again";

/** A client whose verifier accepts every answer, over a node whose replies a test lists for each path. */
function accepting() {
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const client = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: conflict.vault, heartbeatMs: 5_000,
    loadVerifier: async () => acceptAll, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => new FakeSocket(url), scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => 1_000, challenge: () => "ab".repeat(32),
  });
  /** Answers each request to `path` with the next of `replies`, the last one again after them. */
  const reply = (path: string, ...replies: { status: number; body: unknown }[]) => {
    let at = 0;
    node.signed(path, () => ({ status: replies[Math.min(at++, replies.length - 1)]?.status ?? 500, body: JSON.stringify(replies[Math.min(at - 1, replies.length - 1)]?.body), signature: "0x00", timeMs: 1_000, seq: 9 }));
  };
  return { node, client, reply };
}

describe("the refusals the node answered before it logged them", () => {
  it.each([
    [400, "request expired at 1792540800000", { kind: "expired", expires_at: 1_792_540_800_000 }],
    [400, "a never-credited account's request must expire by 1792540800000", { kind: "expiry_too_far", latest: 1_792_540_800_000 }],
    [403, "account has already declared", { kind: "access", reason: "already_attested" }],
    [403, "a sub-account withdraws through its owner's account", { kind: "sub_account_refused" }],
    [403, "a sub-account cannot open sub-accounts", { kind: "sub_account_refused" }],
  ])("reads %s %s as the typed refusal the log carries from V123", async (status, error, reject) => {
    const { client, reply } = accepting();
    reply("/v1/orders", { status, body: { error } });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status, message: error, reject });
  });

  it("leaves an answer it does not know without a typed refusal", async () => {
    const { client, reply } = accepting();
    reply("/v1/orders", { status: 400, body: { error: "request expired" } });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 400, reject: null });
  });
});

describe("a 409 that names no reason", () => {
  it("sends the same signed request once more and returns the second answer", async () => {
    const { node, client, reply } = accepting();
    const events = [{ type: "order_accepted", account: "0xabc", client_id: 1, order_id: 4 }];
    reply("/v1/orders", { status: 409, body: { error: NO_REASON } }, { status: 200, body: events });
    const request = { account: "0xabc", marker: "once" } as unknown as OrderRequest;
    await expect(client.placeOrder(request)).resolves.toEqual({ seq: 9, events });
    expect(node.posts.map((p) => p.body)).toEqual([JSON.stringify(request), JSON.stringify(request)]);
  });

  it("is reported after the second such answer, with nothing sent a third time", async () => {
    const { node, client, reply } = accepting();
    reply("/v1/orders", { status: 409, body: { error: NO_REASON } });
    const refusal = await client.placeOrder({} as OrderRequest).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(EngineError);
    expect(refusal).toMatchObject({ status: 409, sendAgain: true });
    expect(node.posts).toHaveLength(2);
  });

  it("is not read from a 409 that names another reason", async () => {
    const { node, client, reply } = accepting();
    reply("/v1/orders", { status: 409, body: { error: "the same request is already being screened" } });
    await expect(client.placeOrder({} as OrderRequest)).rejects.toMatchObject({ status: 409, sendAgain: false, screening: "duplicate" });
    expect(node.posts).toHaveLength(1);
  });
});
