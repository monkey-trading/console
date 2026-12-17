/** Tests for the live client's judgement of the signer the vault names (monkey-trading/console#280, monkey-trading/engine#595): at the first check, on a later read, and on answers in flight. */

import { describe, expect, it } from "vitest";

import type { AttestationStatus } from "./attestation";
import { LiveEngineClient } from "./live";
import { SIGNER_CONFLICT, SIGNER_SUPERSEDED, SIGNER_UNREAD } from "./signer-naming";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, MOCK_PQ_KEY, MOCK_PQ_KEY_ID, OPERATOR_CLAIM, settle } from "./test-kit";
import { UntrustedError } from "./trust";
import { RefusedAnswer } from "./trust-errors";
import { vectorResponse } from "./test-vectors";
import type { Verifier } from "./verifier";

/** The enclave `acceptAll` reads out of a mock attestation. */
const ENCLAVE = "0x0000000000000000000000000000000000000001";
const OTHER = "0x00000000000000000000000000000000000000bb";
const THIRD = "0x00000000000000000000000000000000000000cc";

function client(verifier: Verifier = acceptAll) {
  const node = new FakeNode();
  node.attestation(() => ENCLAVE);
  const gates: { markets: Promise<void> | null; operator: Promise<void> | null } = { markets: null, operator: null };
  const fetchThrough: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/v1/markets") && gates.markets !== null) await gates.markets;
    if (String(input).endsWith("/v1/operator") && gates.operator !== null) await gates.operator;
    return node.fetch(input, init);
  };
  const sockets: FakeSocket[] = [];
  const live = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: vectorResponse("markets").vault, heartbeatMs: 5_000,
    loadVerifier: async () => verifier, releases: [], acceptsMock: true, fetch: fetchThrough,
    openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; }, scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => 1, challenge: () => "ab".repeat(32),
  });
  const reply = (path: string, body: object) => node.signed(path, () => ({ status: 200, body: JSON.stringify(body), signature: "0x", timeMs: 1, seq: 1 }));
  const operator = (signer: { epoch: number; address: string } | null, enclave: string = ENCLAVE) => reply(OPERATOR_CLAIM, { operator: ENCLAVE, pending_rotation: null, rotation_enabled: true, last_election: null, enclave, ...(signer === null ? {} : { signer }) });
  return { node, live, reply, operator, gates, sockets };
}

describe("the first check", () => {
  it("reads the node's own word on the signer before anything else is taken, and trusts a node whose enclave the vault names", async () => {
    const { node, live, reply, operator } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    expect(live.signatures).toBe("checked");
    await expect(live.markets()).resolves.toEqual([]);
    expect(node.requests.map((request) => request.path).filter((path) => path !== "/v1/attestation")).toEqual([OPERATOR_CLAIM, "/v1/markets"]);
  });

  it("refuses a node the vault names another signer than, before any other answer is taken, and says why", async () => {
    const { node, live, reply, operator } = client();
    operator({ epoch: 6, address: OTHER });
    reply("/v1/markets", []);
    await expect(live.verify()).resolves.toEqual({ kind: "unverified", reason: SIGNER_SUPERSEDED });
    await expect(live.markets()).rejects.toBeInstanceOf(UntrustedError);
    expect(node.requests.some((request) => request.path === "/v1/markets")).toBe(false);
  });

  it("refuses a node whose word names an enclave other than the one it attested, and goes on without one from a node that predates the route", async () => {
    const wrong = client();
    wrong.operator({ epoch: 5, address: ENCLAVE }, OTHER);
    wrong.reply("/v1/markets", []);
    await expect(wrong.live.verify()).resolves.toMatchObject({ kind: "unverified", reason: expect.stringContaining("named a different signing key from the one that signed it") });
    const old = client();
    old.reply("/v1/markets", []);
    await expect(old.live.verify()).resolves.toMatchObject({ kind: "mock" });
    await expect(old.live.markets()).resolves.toEqual([]);
  });

  it("takes a node whose liveness rule does not run: it states no signer", async () => {
    const { live, operator } = client();
    operator(null);
    await expect(live.verify()).resolves.toMatchObject({ kind: "mock" });
  });
});

describe("a first check that cannot read the node's word on the signer", () => {
  it("refuses the node however the read fails, reads nothing else, and trusts it once a later check reads the word", async () => {
    const gate = { refuse: true };
    const refusingClaim: Verifier = { ...acceptAll, verifyResponse: (input) => (gate.refuse && input.pathAndQuery === OPERATOR_CLAIM ? { ok: false, reason: "wrong_signer" } : acceptAll.verifyResponse(input)) };
    const unread = { kind: "unverified", reason: expect.stringContaining(SIGNER_UNREAD) };
    // A node that does not answer, answers unsigned, or is not ready is not serving yet: refused all the same, and a change of server waits on it.
    const notServing = { ...unread, notReady: true };
    const failures: { failure: string; fail: (node: FakeNode) => void; verifier?: Verifier; verdict: object }[] = [
      { failure: "no answer", fail: (node) => node.routes.set(OPERATOR_CLAIM, () => { throw new TypeError("Failed to fetch"); }), verdict: notServing },
      { failure: "an unsigned answer", fail: (node) => node.routes.set(OPERATOR_CLAIM, () => new Response("{}")), verdict: notServing },
      { failure: "an unsigned 404", fail: (node) => node.routes.set(OPERATOR_CLAIM, () => new Response('{"error":"not found"}', { status: 404 })), verdict: notServing },
      { failure: "a signed 503", fail: (node) => node.madeUp(OPERATOR_CLAIM, 503, '{"error":"not ready"}'), verdict: notServing },
      { failure: "an answer that does not verify", fail: () => undefined, verifier: refusingClaim, verdict: unread },
      { failure: "a signed answer off the device clock", fail: (node) => node.signed(OPERATOR_CLAIM, () => ({ status: 200, body: "{}", signature: "0x", timeMs: 60_001, seq: 1 })), verdict: { kind: "clock", skewMs: 60_000 } },
    ];
    for (const { failure, fail, verifier, verdict } of failures) {
      const { node, live, reply } = client(verifier);
      fail(node);
      reply("/v1/markets", []);
      await expect(live.verify(), failure).resolves.toEqual(verdict);
      await expect(live.markets(), failure).rejects.toBeInstanceOf(UntrustedError);
      expect(node.requests.some((request) => request.path === "/v1/markets"), failure).toBe(false);
      // The node's word is read: here it predates the route, as its signed 404 says.
      gate.refuse = false;
      node.madeUp(OPERATOR_CLAIM, 404, '{"error":"not found"}');
      await expect(live.markets(), failure).resolves.toEqual([]);
      gate.refuse = true;
    }
  });
});

describe("a clock verdict from an earlier check", () => {
  it("gives way to the next check's own failure, which the device clock does not explain", async () => {
    const { node, live } = client();
    node.signed(OPERATOR_CLAIM, () => ({ status: 200, body: "{}", signature: "0x", timeMs: 60_001, seq: 1 }));
    await expect(live.verify()).resolves.toEqual({ kind: "clock", skewMs: 60_000 });
    node.routes.set(OPERATOR_CLAIM, () => { throw new TypeError("Failed to fetch"); });
    await expect(live.verify()).resolves.toEqual({ kind: "unverified", reason: expect.stringContaining("The server did not respond."), notReady: true });
  });
});

describe("a later operator read", () => {
  it("refuses the node once it names another signer at a later epoch, and refuses it at every check after", async () => {
    const { live, operator, reply } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    operator({ epoch: 6, address: OTHER });
    await expect(live.stats.operator({ limit: 1 })).rejects.toThrow(SIGNER_SUPERSEDED);
    await expect(live.markets()).rejects.toBeInstanceOf(UntrustedError);
    await expect(live.verify()).resolves.toEqual({ kind: "unverified", reason: SIGNER_SUPERSEDED });
  });

  it("trusts the enclave again once the vault names it at a later epoch", async () => {
    const { live, operator, reply } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    operator({ epoch: 6, address: OTHER });
    await expect(live.stats.operator({ limit: 1 })).rejects.toThrow(SIGNER_SUPERSEDED);
    // The vault names the enclave again, at epoch 7: the first check's own word clears the refusal.
    operator({ epoch: 7, address: ENCLAVE });
    await expect(live.verify()).resolves.toMatchObject({ kind: "mock" });
    await expect(live.markets()).resolves.toEqual([]);
  });
});

describe("an answer in flight", () => {
  it("is discarded when the vault named another signer while it was on its way, valid as its signature is", async () => {
    const { live, operator, reply, gates } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    let release: () => void = () => undefined;
    gates.markets = new Promise<void>((resolve) => { release = resolve; });
    const inFlight = live.markets();
    await settle();
    operator({ epoch: 6, address: OTHER });
    await expect(live.stats.operator({ limit: 1 })).rejects.toThrow(SIGNER_SUPERSEDED);
    release();
    await expect(inFlight).rejects.toThrow(SIGNER_SUPERSEDED);
  });

  it("is discarded when the node now signs as the key a later epoch names, with no wallet to say so", async () => {
    const held = { address: ENCLAVE };
    const attests: Verifier = { ...acceptAll, verifyMockAttestation: () => ({ ok: true, enclave: { address: held.address, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: MOCK_PQ_KEY, release: null, config: null } }) };
    const { live, node, operator, reply, gates } = client(attests);
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    let release: () => void = () => undefined;
    gates.markets = new Promise<void>((resolve) => { release = resolve; });
    const inFlight = live.markets();
    await settle();
    // The node at the same origin now signs as another enclave, and its own word names that key at the next epoch.
    held.address = OTHER;
    node.attestation(() => OTHER);
    operator({ epoch: 6, address: OTHER }, OTHER);
    await expect(live.verify()).resolves.toMatchObject({ kind: "mock" });
    release();
    await expect(inFlight).rejects.toThrow(SIGNER_SUPERSEDED);
  });

  it("is discarded when the node now signs as another key named at the same epoch, and once a later epoch names that key (monkey-trading/console#381)", async () => {
    for (const lands of ["at the same epoch", "at the later epoch"] as const) {
      const held = { address: ENCLAVE };
      const attests: Verifier = { ...acceptAll, verifyMockAttestation: () => ({ ok: true, enclave: { address: held.address, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: MOCK_PQ_KEY, release: null, config: null } }) };
      const { live, node, operator, reply, gates } = client(attests);
      operator({ epoch: 5, address: ENCLAVE });
      reply("/v1/markets", []);
      await live.verify();
      let release: () => void = () => undefined;
      gates.markets = new Promise<void>((resolve) => { release = resolve; });
      const inFlight = live.markets();
      await settle();
      // The node at the same origin now signs as another enclave, whose word names that key at the epoch the first was named at.
      held.address = OTHER;
      node.attestation(() => OTHER);
      operator({ epoch: 5, address: OTHER }, OTHER);
      await expect(live.verify(), lands).resolves.toEqual({ kind: "unverified", reason: SIGNER_CONFLICT });
      if (lands === "at the later epoch") {
        operator({ epoch: 6, address: OTHER }, OTHER);
        await expect(live.verify(), lands).resolves.toMatchObject({ kind: "mock" });
      }
      release();
      // A later epoch that names the other key makes the first one another signer, not a conflict.
      await expect(inFlight, lands).rejects.toThrow(lands === "at the later epoch" ? SIGNER_SUPERSEDED : SIGNER_CONFLICT);
    }
  });

  it("is discarded, and the verdict ends, when two keys named at its epoch are put to the client (monkey-trading/console#381)", async () => {
    const { live, operator, reply, gates } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    const statuses: AttestationStatus[] = [];
    live.watch((event) => { if (event.type === "attestation") statuses.push(event.status); });
    let release: () => void = () => undefined;
    gates.markets = new Promise<void>((resolve) => { release = resolve; });
    const inFlight = live.markets();
    await settle();
    live.heedSigner({ epoch: 5, address: null });
    expect(statuses).toEqual([{ kind: "unverified", reason: SIGNER_CONFLICT }]);
    release();
    await expect(inFlight).rejects.toThrow(SIGNER_CONFLICT);
    // The node's own word still names its key at that epoch, which no word now takes.
    await expect(live.verify()).resolves.toEqual({ kind: "unverified", reason: SIGNER_CONFLICT });
  });

  it("ends an archive scan under a signer the vault stopped naming, on the next frame", async () => {
    const { live, operator, reply, sockets } = client();
    operator({ epoch: 5, address: ENCLAVE });
    reply("/v1/markets", []);
    await live.verify();
    const scan = live.scanMarks(0, { maxMessages: 100, maxMs: 60_000, coverMs: 1_000, stepMs: 1_000 }, {}, {});
    await settle();
    const socket = sockets.at(-1);
    if (socket === undefined) throw new Error("the scan opened no socket");
    operator({ epoch: 6, address: OTHER });
    await expect(live.stats.operator({ limit: 1 })).rejects.toThrow(SIGNER_SUPERSEDED);
    socket.onmessage?.call(socket as never, { data: JSON.stringify({ n: 0, msg: "{}" }) } as MessageEvent); // the scan reads only the frame text
    await expect(scan).rejects.toThrow("The scan was cancelled.");
  });

  it("keeps what a refused node last said, at the first check and at every read after, so the follower can still learn the operator now named", async () => {
    const { live, node, reply } = client();
    node.signed(OPERATOR_CLAIM, () => ({ status: 200, body: JSON.stringify({ operator: ENCLAVE, pending_rotation: null, rotation_enabled: true, last_election: null, enclave: ENCLAVE, signer: { epoch: 6, address: OTHER }, api_hostname: { hostname: "b.example", block: 1, block_hash: "0x" } }), signature: "0x", timeMs: 1, seq: 1 }));
    reply("/v1/markets", []);
    await live.verify();
    for (let reads = 0; reads < 2; reads += 1) {
      const refused = await live.stats.operator({ limit: 1 }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(RefusedAnswer);
      expect((refused as RefusedAnswer).answer).toMatchObject({ api_hostname: { hostname: "b.example" } });
    }
  });
});

describe("the highest signer the client has heard named (monkey-trading/console#377)", () => {
  it("is reported through watch as it rises, from the first check, a later read or a signer put to the client, with the new signer readable, and not otherwise", async () => {
    const { live, operator } = client();
    const told: (number | undefined)[] = [];
    live.watch((event) => { if (event.type === "signer") told.push(live.signerNamed()?.epoch); });
    operator({ epoch: 5, address: ENCLAVE });
    await live.verify();
    await live.stats.operator({ limit: 1 });
    operator({ epoch: 6, address: ENCLAVE });
    await live.stats.operator({ limit: 1 });
    live.heedSigner({ epoch: 6, address: ENCLAVE });
    live.heedSigner({ epoch: 7, address: OTHER });
    expect(told).toEqual([5, 6, 7]);
  });

  it("counts what an operator answer names that lands after its enclave was put aside, fresh, a 2xx and for its own enclave, and refuses it with its route when it can be read and the route read before otherwise", async () => {
    const lateRoute = (enclave: string | null) => ({ operator: ENCLAVE, pending_rotation: null, rotation_enabled: true, last_election: null, ...(enclave === null ? {} : { enclave }), signer: { epoch: 9, address: THIRD } });
    const firstRoute = { operator: ENCLAVE, pending_rotation: null, rotation_enabled: true, last_election: null, enclave: ENCLAVE, signer: { epoch: 5, address: ENCLAVE } };
    const counted = { epoch: 9, address: THIRD };
    const uncounted = { epoch: 8, address: OTHER };
    const lands = [
      { answer: "fresh, its own enclave", status: 200, body: JSON.stringify(lateRoute(ENCLAVE)), timeMs: 1, named: counted, carries: lateRoute(ENCLAVE) },
      { answer: "fresh, naming no enclave", status: 200, body: JSON.stringify(lateRoute(null)), timeMs: 1, named: counted, carries: lateRoute(null) },
      { answer: "naming another enclave", status: 200, body: JSON.stringify(lateRoute(OTHER)), timeMs: 1, named: uncounted, carries: lateRoute(OTHER) },
      { answer: "signed 31 s off the device clock", status: 200, body: JSON.stringify(lateRoute(ENCLAVE)), timeMs: 31_002, named: uncounted, carries: firstRoute },
      { answer: "a signed 404", status: 404, body: JSON.stringify({ error: "not found", ...lateRoute(ENCLAVE) }), timeMs: 1, named: uncounted, carries: firstRoute },
      { answer: "fresh, not JSON", status: 200, body: "not json", timeMs: 1, named: uncounted, carries: firstRoute },
    ];
    for (const { answer, status, body, timeMs, named, carries } of lands) {
      const { node, live, operator, gates } = client();
      operator({ epoch: 5, address: ENCLAVE });
      await live.verify();
      let release = () => {};
      gates.operator = new Promise<void>((resolve) => { release = resolve; });
      node.signed("/v1/operator", () => ({ status, body, signature: "0x", timeMs, seq: 1 }));
      // A page's read of the route is in flight when another node's word puts the enclave aside.
      const late = live.stats.operator();
      await settle();
      live.heedSigner({ epoch: 8, address: OTHER });
      release();
      const refused = await late.then(() => null, (error: unknown) => error);
      expect(refused, answer).toBeInstanceOf(RefusedAnswer);
      expect([live.signerNamed(), (refused as RefusedAnswer).answer], answer).toEqual([named, carries]); // a RefusedAnswer, as asserted above
    }
  });
});
