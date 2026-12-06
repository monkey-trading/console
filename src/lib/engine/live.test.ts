/** Tests for the live client's signed reads, against the engine's known-answer vectors and the real verifier. */

import { describe, expect, it } from "vitest";

import { LiveEngineClient } from "./live";
import { dev, markets, replyOf, setup, production, vectorSigning } from "./live-setup";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, mockAttestation, settle } from "./test-kit";
import { VECTORS, vectorResponse } from "./test-vectors";
import { SignatureError, UntrustedError } from "./trust";

describe("signed reads", () => {
  it("returns a read whose signature the attested enclave made for this request, sending its challenge", async () => {
    const { node, client } = setup();
    await expect(client.markets()).resolves.toEqual(JSON.parse(markets.body));
    expect(node.requests.filter((r) => r.path === "/v1/markets")).toEqual([{ path: "/v1/markets", challenge: markets.challenge }]);
    expect(node.requests[0]?.challenge).toBeNull();
  });

  it("sets no cache mode on a read or an action, so the browser keeps the node's preflight answer for its max-age", async () => {
    // Chrome skips its preflight cache for `cache: "no-store"` and `"no-cache"` alike, so every signed read cost an OPTIONS as well (measured, console#160).
    // A cached answer cannot pass for a fresh one: each read's challenge is new, and the signature covers it (the replay test below).
    const { node, client } = setup();
    await client.markets();
    // The attestation's plain read carries no custom header, so it is no preflight and keeps its own mode.
    const signed = node.inits.filter((init) => new Headers(init?.headers).has("X-Engine-Challenge"));
    // The first check's read of the node's own word on the vault's signer, then the markets.
    expect(signed).toHaveLength(2);
    for (const init of signed) expect(init).not.toHaveProperty("cache");
  });

  it("rejects a read whose body was altered in transit, and shows nothing", async () => {
    const { node, client } = setup();
    node.signed("/v1/markets", () => replyOf(markets, { body: vectorResponse("altered body").body }));
    await expect(client.markets()).rejects.toBeInstanceOf(SignatureError);
  });

  it("rejects a recorded response replayed under another challenge", async () => {
    const { client } = setup({ challenge: vectorResponse("replayed under another challenge").challenge });
    await expect(client.markets()).rejects.toThrow("failed verification");
  });

  it("rejects an answer signed by a key other than the attested address", async () => {
    const { node, client } = setup();
    node.signed("/v1/markets", () => replyOf(markets, { signature: vectorResponse("another key").signature }));
    await expect(client.markets()).rejects.toBeInstanceOf(SignatureError);
  });

  it("rejects an answer signed for another chain than the build pins", async () => {
    const { client } = setup({ chainId: 1 });
    // The first check's read of the node's own word on the vault's signer is the first answer refused.
    await expect(client.verify()).resolves.toMatchObject({ kind: "unverified", reason: expect.stringContaining("failed verification") });
    await expect(client.markets()).rejects.toThrow("failed verification");
  });

  it("rejects an answer with no signature, whatever its status", async () => {
    const { node, client } = setup();
    node.routes.set("/v1/markets", () => new Response("[]", { status: 200 }));
    await expect(client.markets()).rejects.toThrow("was not signed");
    node.routes.set("/v1/markets", () => new Response('{"error":"rate limited"}', { status: 429 }));
    await expect(client.markets()).rejects.toThrow("HTTP 429");
  });

  it("rejects an answer whose signed time is more than 30 s from the device clock, and says the clock is wrong", async () => {
    const { client, events } = setup({ nowMs: markets.time_ms + 31_000 });
    await expect(client.markets()).rejects.toThrow("device clock");
    expect(events).toContainEqual({ type: "attestation", status: { kind: "clock", skewMs: -31_000 } });
  });

  it("accepts a signed time within 30 s, and returns to trusted once a wrong clock is corrected", async () => {
    let now = markets.time_ms + 31_000;
    const { client, events } = setup({ nowMs: () => now });
    await expect(client.markets()).rejects.toThrow("device clock");
    now = markets.time_ms + 30_000;
    await expect(client.markets()).resolves.toHaveLength(1);
    // The first check's own read meets the wrong clock, and the check after the correction trusts the node.
    expect(events.flatMap((e) => (e.type === "attestation" ? [e.status.kind] : []))).toEqual(["checking", "clock", "checking", "mock"]);
  });
});

describe("what the build trusts", () => {
  it("accepts the node's mock attestation only in a dev build, through the dev-only entry point", async () => {
    const { client } = setup();
    await expect(client.verify()).resolves.toEqual({ kind: "mock" });
    expect(dev.verifyMockAttestation).toBeDefined();
  });

  it("refuses a mock attestation in a production build, with the message, and its verifier has no mock entry point", async () => {
    const { client } = setup({ acceptsMock: false, verifier: production });
    expect(production.verifyMockAttestation).toBeUndefined();
    await expect(client.verify()).resolves.toEqual({ kind: "unverified", reason: "The server is a test server that cannot be verified, so this version of the app does not connect to it." });
    await expect(client.markets()).rejects.toThrow("test server that cannot be verified");
  });

  it("never lets a mock quote pass the hardware check", () => {
    const mock = mockAttestation(VECTORS.signer);
    expect(production.verifyAttestation({ attestation: mock, manifests: [], collateral: "{}", nowMs: 0 }).ok).toBe(false);
    expect(production.verifyAttestation({ attestation: mock.replace('"mock"', '"sev_snp"'), manifests: [], collateral: "{}", nowMs: 0 }).ok).toBe(false);
  });

  it("trusts a hardware quote only with its collateral, and refuses one it cannot verify", async () => {
    const { node, client } = setup();
    node.routes.set("/v1/attestation", () => new Response(JSON.stringify({ provider: "sev_snp", enclave_address: VECTORS.signer, config_sha256: `0x${"c0".repeat(32)}`, quote: "0xab" })));
    await expect(client.verify()).resolves.toMatchObject({ kind: "unverified", reason: expect.stringContaining("certificates") });
    node.routes.set("/v1/attestation/collateral", () => new Response("{}"));
    await expect(client.verify()).resolves.toMatchObject({ kind: "unverified" });
    await expect(client.markets()).rejects.toBeInstanceOf(UntrustedError);
  });

  it("does not trust a node whose verifier cannot be loaded, and tries again on the next check", async () => {
    const node = new FakeNode(vectorSigning());
    node.attestation(() => VECTORS.signer);
    let attempts = 0;
    const client = new LiveEngineClient({
      origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: markets.vault, heartbeatMs: 5_000,
      loadVerifier: async () => { if (++attempts === 1) throw new Error("The verifier's WebAssembly does not match the build's pin."); return dev; },
      releases: [], acceptsMock: true, fetch: node.fetch, openSocket: () => { throw new Error("unused"); }, scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => markets.time_ms,
    });
    await expect(client.verify()).resolves.toMatchObject({ kind: "unverified", reason: expect.stringContaining("pin") });
    await expect(client.verify()).resolves.toEqual({ kind: "mock" });
  });

  it("reports its signatures as checked", () => {
    expect(setup().client.signatures).toBe("checked");
  });
});

describe("the other reads", () => {
  it("maps a signed refusal to an EngineError with its status, message and access reason", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    const refusal = (status: number, body: string) => node.signed("/v1/accounts/0xabc", () => ({ status, body, signature: "0x", timeMs: markets.time_ms, seq: 1 }));
    refusal(404, '{"error":"not found"}');
    await expect(client.account("0xabc")).rejects.toMatchObject({ name: "EngineError", status: 404, message: "not found", reject: null });
    refusal(403, '{"error":"access refused","reason":"united_states"}');
    await expect(client.account("0xabc")).rejects.toMatchObject({ status: 403, reject: { kind: "access", reason: "united_states" } });
    refusal(503, "<html>");
    await expect(client.account("0xabc")).rejects.toMatchObject({ status: 503, message: "The server returned an error (HTTP 503)." });
  });

  it("reads the account routes and history with its query", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    const ok = (path: string, body: unknown) => node.signed(path, () => ({ status: 200, body: JSON.stringify(body), signature: "0x", timeMs: markets.time_ms, seq: 1 }));
    ok("/v1/accounts/0xabc/nonce", { next_nonce: 3 });
    ok("/v1/accounts/0xabc/eligibility", { class: null, statement: null });
    ok("/v1/accounts/0xabc/withdrawals", { seq: 1, queue: [], next: null });
    ok("/v1/accounts/0xabc/history?limit=100&before=5%3A0", { events: [], next: null, retained_from_ms: null });
    ok("/v1/accounts/0xabc/history?limit=1", { events: [], next: null, retained_from_ms: 1_792_000_000_000 });
    ok("/v1/accounts/0xabc/history?limit=2", { events: [], next: null });
    ok("/v1/accounts/0xabc/history?limit=3", { events: [], next: null, retained_from_ms: 1e20 });
    ok("/v1/accounts/0xabc/history?limit=4", { events: [], next: null, retained_from_ms: "1792000000000" });
    await expect(client.history("0xabc", { limit: 1 })).resolves.toMatchObject({ retained_from_ms: 1_792_000_000_000 });
    await expect(client.history("0xabc", { limit: 2 })).resolves.toMatchObject({ retained_from_ms: null });
    await expect(client.history("0xabc", { limit: 3 })).resolves.toMatchObject({ retained_from_ms: null });
    await expect(client.history("0xabc", { limit: 4 })).resolves.toMatchObject({ retained_from_ms: null });
    const proof = { seq: 40, root: `0x${"11".repeat(32)}`, account: "0xabc", entitled: "5000000000000000000", siblings: [`0x${"22".repeat(32)}`] };
    ok("/v1/accounts/0xabc/emissions", proof);
    await expect(client.nonce("0xabc")).resolves.toEqual({ next_nonce: 3, time_ms: markets.time_ms });
    await expect(client.eligibility("0xabc")).resolves.toEqual({ class: null, statement: null });
    await expect(client.withdrawalQueue("0xabc")).resolves.toMatchObject({ queue: [] });
    await expect(client.history("0xabc", { limit: 100, before: "5:0" })).resolves.toEqual({ events: [], next: null, retained_from_ms: null });
    await expect(client.emissions("0xabc")).resolves.toEqual(proof);
  });

  it("reads the engine holding no entitlement as null, not an error", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    node.signed("/v1/accounts/0xabc/emissions", () => ({ status: 404, body: '{"error":"not found"}', signature: "0x", timeMs: markets.time_ms, seq: 1 }));
    await expect(client.emissions("0xabc")).resolves.toBeNull();
  });

});

describe("the marks history route", () => {
  it("requests the window's page with its query and returns the parsed marks", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    const page = { entries: [{ ts: 1_000, open: "100", high: "102", low: "99", close: "101", provenance: "log_derived" }, { ts: 2_000, open: "101", high: "103", low: "100", close: "102", provenance: "seeded_from_provider" }], next: 3_000 };
    node.signed("/v1/markets/7/marks?resolution=1m&from_ms=0&to_ms=5000", () => ({ status: 200, body: JSON.stringify(page), signature: "0x", timeMs: markets.time_ms, seq: 1 }));
    await expect(client.marks(7, "1m", 0, 5_000)).resolves.toEqual(page);
    expect(node.requests.map((r) => r.path)).toContain("/v1/markets/7/marks?resolution=1m&from_ms=0&to_ms=5000");
  });

  it("propagates a signed 404, which turns the chart to its archive-scan fallback", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    node.signed("/v1/markets/7/marks?resolution=1s&from_ms=0&to_ms=5000", () => ({ status: 404, body: '{"error":"not found"}', signature: "0x", timeMs: markets.time_ms, seq: 1 }));
    await expect(client.marks(7, "1s", 0, 5_000)).rejects.toMatchObject({ status: 404 });
  });

  it("carries a signed 503's Retry-After as the wait it names, and refuses an unsigned 503 as it does any unsigned answer", async () => {
    const { node, client } = setup({ verifier: acceptAll });
    const path = "/v1/markets/7/marks?resolution=1m&from_ms=0&to_ms=5000";
    node.signed(path, () => ({ status: 503, body: '{"error":"not ready"}', signature: "0x", timeMs: markets.time_ms, seq: 1, retryAfter: "5" }));
    await expect(client.marks(7, "1m", 0, 5_000)).rejects.toMatchObject({ status: 503, retryAfterMs: 5_000 });
    node.signed(path, () => ({ status: 503, body: '{"error":"not ready"}', signature: "0x", timeMs: markets.time_ms, seq: 1, retryAfter: "soon" }));
    await expect(client.marks(7, "1m", 0, 5_000)).rejects.toMatchObject({ status: 503, retryAfterMs: null });
    node.routes.set(path, () => new Response('{"error":"not ready"}', { status: 503, headers: { "Retry-After": "5" } }));
    await expect(client.marks(7, "1m", 0, 5_000)).rejects.toThrow("was not signed");
  });
});

describe("a stream replaced while the node is being verified", () => {
  it("leaves exactly one live socket when a subscriber leaves and another arrives", async () => {
    const node = new FakeNode(vectorSigning());
    node.attestation(() => VECTORS.signer);
    const sockets: FakeSocket[] = [];
    const client = new LiveEngineClient({
      origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: markets.vault, heartbeatMs: 5_000, loadVerifier: async () => acceptAll,
      releases: [], acceptsMock: true, fetch: node.fetch, openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
      scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => markets.time_ms,
    });
    // React's setup, cleanup, setup: the first stream is stopped while its open still waits on the verifier.
    client.subscribe(() => {})();
    client.subscribe(() => {});
    await settle();
    expect(sockets.filter((socket) => !socket.closed)).toHaveLength(1);
    expect(sockets).toHaveLength(1);
  });
});
