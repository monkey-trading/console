/** Tests for the live client's senior notes routes: the signed read, and the requests it posts with the events the node signed. */

import { describe, expect, it } from "vitest";

import { EngineError } from "./client";
import { LiveEngineClient } from "./live";
import type { NotesView } from "./notes-types";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket } from "./test-kit";
import { VECTORS, vectorResponse } from "./test-vectors";

const ACCOUNT = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

/** A client whose verifier accepts every answer, over a node whose routes the test sets. */
function accepting() {
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const client = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: vectorResponse("nonce conflict").vault, heartbeatMs: 5_000,
    loadVerifier: async () => acceptAll, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => new FakeSocket(url), scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => 1_000, challenge: () => "ab".repeat(32),
  });
  const reply = (path: string, status: number, body: unknown, seq = 9) => node.signed(path, () => ({ status, body: JSON.stringify(body), signature: "0x00", timeMs: 1_000, seq }));
  return { node, client, reply };
}

const VIEW: NotesView = {
  terms: { coupon_bps: 500, tier_boosts_bps: [0, 1000], coverage_bps: 30_000, redemption_notice_ms: 2_419_200_000, cut_notice_ms: 3_024_000_000 },
  claims: "1000", value: "1", notes_value: "1000", nav: "20001000", junior_nav: "20000000", capacity: "60000000", available: "59999000", holders: 1, queued: 0, queue: [],
};

describe("the senior notes routes", () => {
  it("reads the notes from /v1/notes as the node signed them", async () => {
    const { node, client, reply } = accepting();
    reply("/v1/notes", 200, VIEW);
    await expect(client.notes.view()).resolves.toEqual(VIEW);
    expect(node.posts).toEqual([]);
  });

  it("reads a node that predates the notes as a 404", async () => {
    const { client, reply } = accepting();
    reply("/v1/notes", 404, { error: "not found" });
    await expect(client.notes.view()).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ["subscribe", "/v1/notes/subscribe", { account: ACCOUNT, amount: "250", auth: { nonce: 1, expires_at: 2, signature: "0xab" } }],
    ["redeem", "/v1/notes/redeem", { account: ACCOUNT, amount: "250", whole: true, auth: { nonce: 1, expires_at: 2, signature: "0xab" } }],
  ] as const)("%s posts the request as given to %s and returns the events with the seq the node signed", async (method, path, request) => {
    const { node, client, reply } = accepting();
    const events = [{ type: "notes_rejected", account: ACCOUNT, amount: "250", reason: { kind: "notes_refused", reason: "the senior notes are closed" } }];
    reply(path, 200, events, 77);
    await expect(client.notes[method](request)).resolves.toEqual({ seq: 77, events });
    expect(node.posts).toEqual([{ path, method: "POST", contentType: "application/json", body: JSON.stringify(request) }]);
  });

  it("reports a signed refusal of a request as the engine's", async () => {
    const { client, reply } = accepting();
    reply("/v1/notes/subscribe", 401, { error: "invalid signature" });
    const refusal = await client.notes.subscribe({ account: ACCOUNT, amount: "1" }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(EngineError);
    expect(refusal).toMatchObject({ status: 401, reject: { kind: "invalid_signature" } });
  });
});
