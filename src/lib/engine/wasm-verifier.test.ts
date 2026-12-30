/**
 * Tests for the console's wrapper of the engine's browser verifier: every known-answer vector reaches the verdict engine-wire gives it,
 * and every identity is held to both signatures, whatever the answer carries.
 */

import { describe, expect, it } from "vitest";

import { MOCK_PQ_KEY_ID, mockAttestation } from "./test-kit";
import { loadGlue, readWasm, VECTORS, vectorResponse } from "./test-vectors";
import type { EnclaveIdentity, ResponseInput, ResponseInputV2, Verdict, Verifier } from "./verifier";
import { createWasmVerifier } from "./wasm-verifier";

const glue = await loadGlue();
await glue.default({ module_or_path: await readWasm() });
const hybrid = createWasmVerifier(glue, { allowMock: true });
const ATTESTED: EnclaveIdentity = { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: VECTORS.pq_public_key };
/** The verifier's refusals, as it words them. */
const KEY_UNREADABLE = "the ML-DSA public key is not 1952 bytes of standard base64";
const V1_REFUSED = "the attestation is a v1 bundle, which binds no ML-DSA key, and no verifier takes one";

/** `name`'s response as the console received it, checked under `signer`; `pqSignature` stands in for the header when given. */
function input(name: string, signer: EnclaveIdentity = ATTESTED, pqSignature?: string | null): ResponseInput {
  const v = vectorResponse(name);
  return {
    signer, chainId: v.chain_id, vault: v.vault, challenge: v.challenge, method: v.method, pathAndQuery: v.path_and_query, requestBody: new TextEncoder().encode(v.request_body),
    status: v.status, signature: v.signature, pqSignature: pqSignature === undefined ? v.pq_signature : pqSignature, time: String(v.time_ms), seq: String(v.head_seq), echoedChallenge: v.challenge, body: new TextEncoder().encode(v.body),
  };
}

/** Each frame of `connection` at its arrival, then its bare point if it has one: the first failure's reason, or null. */
function replay(verifier: Verifier, connection: (typeof VECTORS.connections)[number]) {
  const frames = verifier.openFrames({ signer: ATTESTED, chainId: connection.chain_id, vault: connection.vault, challenge: connection.challenge, pathAndQuery: connection.path_and_query, heartbeatMs: connection.heartbeat_interval_ms, version: 1 });
  const verdicts: Verdict<object>[] = connection.frames.map((frame, i) => frames.verify(JSON.stringify(frame), connection.arrivals[i] ?? 0));
  if (connection.point !== undefined) verdicts.push(frames.confirmPoint(JSON.stringify(connection.point), connection.point_arrival ?? 0));
  const failed = verdicts.find((verdict) => !verdict.ok);
  return { failed: failed === undefined || failed.ok ? null : failed.reason, waiting: frames.waiting() };
}

describe("the engine's known answers", () => {
  it("verifies each response vector with both signatures, and refuses each that names an error", () => {
    for (const v of VECTORS.responses) expect(hybrid.verifyResponse(input(v.name)).ok, v.name).toBe(v.error === null);
  });

  it("confirms each connection vector's frames through its chain points, and refuses each that names an error", () => {
    for (const connection of VECTORS.connections) {
      const { failed, waiting } = replay(hybrid, connection);
      expect(failed === null, connection.name).toBe(connection.error === null);
      if (connection.error === null) expect(waiting, connection.name).toBe(connection.unconfirmed !== null);
    }
  });
});

/** `v`'s version 2 answer as the console received it: the five headers that name its history come from the vector's head. */
function inputV2(v: (typeof VECTORS.responses_v2)[number], overrides: Partial<ResponseInputV2> = {}): ResponseInputV2 {
  return {
    signer: ATTESTED, chainId: v.chain_id, vault: v.vault, challenge: v.challenge, method: v.method, pathAndQuery: v.path_and_query, requestBody: new TextEncoder().encode(v.request_body),
    status: v.status, signature: v.signature, pqSignature: v.pq_signature, time: String(v.time_ms), seq: String(v.head_seq), echoedChallenge: v.challenge, body: new TextEncoder().encode(v.body),
    epoch: String(v.head.epoch), turn: String(v.head.turn), position: String(v.head.position), historySeq: String(v.head.seq), prefix: v.head.prefix, ...overrides,
  };
}

/** The verifier's words for each kind of refusal the vectors record. */
const REFUSED: Record<string, string> = {
  wrong_signer: "the signature is not the attested key's over these bytes",
  wrong_pq_signer: "the ML-DSA signature is not the attested key's over these bytes",
  missing_pq_signature: "no ML-DSA signature, which the attested identity requires",
  frame_head: "a version 3 frame names no head, or a version 2 frame names one",
  unsupported_version: "frame version 2 is not 3",
};

/** Each frame of the version 2 `connection` at its arrival, stopping at the first failure: how many verified, why the next did not, and what the verifier then holds. */
function replayV2(connection: (typeof VECTORS.connections_v2)[number]) {
  const frames = hybrid.openFrames({ signer: ATTESTED, chainId: connection.chain_id, vault: connection.vault, challenge: connection.challenge, pathAndQuery: connection.path_and_query, heartbeatMs: connection.heartbeat_interval_ms, version: 2 });
  let verified = 0;
  let failed: string | null = null;
  for (const [i, frame] of connection.frames.entries()) {
    const verdict = frames.verify(JSON.stringify(frame), connection.arrivals[i] ?? 0);
    if (!verdict.ok) {
      failed = verdict.reason;
      break;
    }
    verified += 1;
  }
  return { verified, failed, waiting: frames.waiting(), history: frames.history() };
}

describe("the engine's known version 2 answers", () => {
  it("verifies each version 2 answer vector, naming the history and inner hash it records, and refuses each that names an error for that reason", () => {
    for (const v of VECTORS.responses_v2) {
      const verdict = hybrid.verifyResponseV2(inputV2(v));
      expect(verdict.ok, v.name).toBe(v.error === null);
      if (!verdict.ok) expect(verdict.reason, v.name).toBe(REFUSED[v.error ?? ""]);
      if (verdict.ok) {
        expect(verdict.history, v.name).toEqual({ head: { epoch: String(v.head.epoch), turn: String(v.head.turn), position: v.head.position, seq: String(v.head.seq), prefix: v.head.prefix }, inner: v.inner });
        expect(verdict.response.timeMs, v.name).toBe(v.time_ms);
      }
    }
  });

  it("refuses an answer that names no history, and a version 1 answer under the version 2 rules", () => {
    const v = VECTORS.responses_v2[0];
    if (v === undefined) throw new Error("no version 2 vector");
    for (const name of ["epoch", "turn", "position", "historySeq", "prefix"] as const) expect(hybrid.verifyResponseV2(inputV2(v, { [name]: null })).ok, name).toBe(false);
    expect(hybrid.verifyResponseV2({ ...input("markets"), epoch: "1", turn: "0", position: "0", historySeq: "1204", prefix: v.head.prefix }).ok).toBe(false);
  });

  it("refuses a version 2 answer that names another history than the one it was signed with", () => {
    const v = VECTORS.responses_v2[0];
    if (v === undefined) throw new Error("no version 2 vector");
    expect(hybrid.verifyResponseV2(inputV2(v, { epoch: "2" })).ok).toBe(false);
    expect(hybrid.verifyResponseV2(inputV2(v, { prefix: `0x${"00".repeat(32)}` })).ok).toBe(false);
  });

  it("replays each version 2 connection vector as recorded: its frames verified, the history of the last, and the reason the next was refused", () => {
    for (const connection of VECTORS.connections_v2) {
      const { verified, failed, waiting, history } = replayV2(connection);
      expect(verified, connection.name).toBe(connection.verified);
      expect(failed, connection.name).toBe(connection.error === null ? null : REFUSED[connection.error]);
      expect(history?.head ?? null, connection.name).toEqual(connection.history === null ? null : { ...connection.history, epoch: String(connection.history.epoch), turn: String(connection.history.turn), seq: String(connection.history.seq) });
      if (connection.error === null) expect(waiting, connection.name).toBe(connection.unconfirmed !== null);
    }
  });

  it("refuses a version 1 frame on a version 2 connection, and a version 2 frame on a version 1 one", () => {
    const first = VECTORS.connections_v2[0];
    if (first === undefined) throw new Error("no version 2 vector");
    const oldFrame = VECTORS.connections[0];
    const v2 = hybrid.openFrames({ signer: ATTESTED, chainId: first.chain_id, vault: first.vault, challenge: first.challenge, pathAndQuery: first.path_and_query, heartbeatMs: first.heartbeat_interval_ms, version: 2 });
    expect(v2.verify(JSON.stringify(oldFrame?.frames[0]), 0).ok).toBe(false);
    const v1 = hybrid.openFrames({ signer: ATTESTED, chainId: first.chain_id, vault: first.vault, challenge: first.challenge, pathAndQuery: first.path_and_query, heartbeatMs: first.heartbeat_interval_ms, version: 1 });
    expect(v1.verify(JSON.stringify(first.frames[0]), 0).ok).toBe(false);
  });
});

describe("the hybrid rule", () => {
  it("refuses an answer without its ML-DSA signature", () => {
    expect(hybrid.verifyResponse(input("markets", ATTESTED, null))).toEqual({ ok: false, reason: "no ML-DSA signature, which the attested identity requires" });
  });

  it("refuses every answer and frame under an identity whose ML-DSA key does not parse", () => {
    const unreadable = { ...ATTESTED, pqPublicKey: "AAAA" };
    expect(hybrid.verifyResponse(input("markets", unreadable))).toEqual({ ok: false, reason: KEY_UNREADABLE });
    const frames = hybrid.openFrames({ signer: unreadable, chainId: 31337, vault: VECTORS.connections[0]?.vault ?? "", challenge: "ab".repeat(32), pathAndQuery: "/v1/stream", heartbeatMs: 5_000, version: 1 });
    expect(frames.verify(JSON.stringify(VECTORS.connections[0]?.frames[0]), 0)).toEqual({ ok: false, reason: KEY_UNREADABLE });
  });

  it("reads a development server's attestation with its key, and refuses one whose v1 bundle names none", () => {
    expect(hybrid.verifyMockAttestation?.(mockAttestation(VECTORS.signer))).toEqual({ ok: true, enclave: { ...ATTESTED, release: null, config: null } });
    expect(hybrid.verifyMockAttestation?.(mockAttestation(VECTORS.signer, null))).toEqual({ ok: false, reason: V1_REFUSED });
  });
});
