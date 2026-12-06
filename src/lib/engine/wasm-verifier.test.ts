/**
 * Tests for the console's wrapper of the engine's browser verifier: every known-answer vector reaches the verdict engine-wire gives it,
 * and whether an answer must carry both signatures follows from the identity the build accepts, never from the answer.
 */

import { describe, expect, it } from "vitest";

import { mockAttestation } from "./test-kit";
import { loadGlue, readWasm, VECTORS, vectorResponse } from "./test-vectors";
import type { EnclaveIdentity, ResponseInput, Verdict, Verifier } from "./verifier";
import { CLASSICAL_REFUSED, createWasmVerifier, type VerifierModule } from "./wasm-verifier";

const glue = await loadGlue();
await glue.default({ module_or_path: await readWasm() });
const hybrid = createWasmVerifier(glue, { allowMock: true, alphaClassical: false });
const alpha = createWasmVerifier(glue, { allowMock: true, alphaClassical: true });
const ATTESTED: EnclaveIdentity = { address: VECTORS.signer, pqPublicKey: VECTORS.pq_public_key };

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
  const frames = verifier.openFrames({ signer: ATTESTED, chainId: connection.chain_id, vault: connection.vault, challenge: connection.challenge, pathAndQuery: connection.path_and_query, heartbeatMs: connection.heartbeat_interval_ms });
  const verdicts: Verdict<object>[] = connection.frames.map((frame, i) => frames.verify(JSON.stringify(frame), connection.arrivals[i] ?? 0));
  if (connection.point !== undefined) verdicts.push(frames.confirmPoint(JSON.stringify(connection.point), connection.point_arrival ?? 0));
  const failed = verdicts.find((verdict) => !verdict.ok);
  return { failed: failed === undefined || failed.ok ? null : failed.reason, confirmedOffset: frames.confirmedOffset(), waiting: frames.waiting() };
}

describe("the engine's known answers", () => {
  it("verifies each response vector with both signatures, and refuses each that names an error", () => {
    for (const v of VECTORS.responses) expect(hybrid.verifyResponse(input(v.name)).ok, v.name).toBe(v.error === null);
  });

  it("confirms each connection vector's frames through its chain points, and refuses each that names an error", () => {
    for (const connection of VECTORS.connections) {
      const { failed, confirmedOffset, waiting } = replay(hybrid, connection);
      expect(failed === null, connection.name).toBe(connection.error === null);
      if (connection.error === null) expect([confirmedOffset, waiting], connection.name).toEqual([connection.confirmed_offset, connection.unconfirmed !== null]);
    }
  });
});

describe("the hybrid rule", () => {
  it("refuses an answer without its ML-DSA signature from an identity that names a key, in every build", () => {
    for (const verifier of [hybrid, alpha]) expect(verifier.verifyResponse(input("markets", ATTESTED, null))).toEqual({ ok: false, reason: "no ML-DSA signature, which the attested identity requires" });
  });

  it("refuses an identity with no ML-DSA key outside the alpha's build, whatever the answer carries", () => {
    const classical = { address: VECTORS.signer, pqPublicKey: null };
    expect(hybrid.verifyResponse(input("markets", classical))).toEqual({ ok: false, reason: CLASSICAL_REFUSED });
    const frames = hybrid.openFrames({ signer: classical, chainId: 31337, vault: VECTORS.connections[0]?.vault ?? "", challenge: "ab".repeat(32), pathAndQuery: "/v1/stream", heartbeatMs: 5_000 });
    expect(frames.verify(JSON.stringify(VECTORS.connections[0]?.frames[0]), 0)).toEqual({ ok: false, reason: CLASSICAL_REFUSED });
  });

  it("checks the alpha's identity by ECDSA alone in the alpha's build", () => {
    expect(alpha.verifyResponse(input("markets", { address: VECTORS.signer, pqPublicKey: null }, null)).ok).toBe(true);
  });

  it("reads a development server's attestation with its key, and one without a key only in the alpha's build", () => {
    expect(hybrid.verifyMockAttestation?.(mockAttestation(VECTORS.signer))).toEqual({ ok: true, enclave: { ...ATTESTED, release: null, config: null } });
    expect(hybrid.verifyMockAttestation?.(mockAttestation(VECTORS.signer, null))).toEqual({ ok: false, reason: CLASSICAL_REFUSED });
    expect(alpha.verifyMockAttestation?.(mockAttestation(VECTORS.signer, null))).toEqual({ ok: true, enclave: { address: VECTORS.signer, pqPublicKey: null, release: null, config: null } });
  });

  it("asks the engine's check of a hardware quote for the alpha's v1 bundle only in the alpha's build", () => {
    const asked: (boolean | null | undefined)[] = [];
    // Stands in for the module's one export these calls reach; the real check runs in trust-release.test.ts.
    const stub = { verifyAttestation: (...args: Parameters<VerifierModule["verifyAttestation"]>) => (asked.push(args[5]), { enclaveAddress: VECTORS.signer, pqPublicKey: undefined }) } as unknown as VerifierModule;
    const quote = { attestation: "{}", manifests: [], collateral: "{}", nowMs: 0 };
    expect(createWasmVerifier(stub, { allowMock: false, alphaClassical: false }).verifyAttestation(quote)).toEqual({ ok: false, reason: CLASSICAL_REFUSED });
    expect(createWasmVerifier(stub, { allowMock: false, alphaClassical: true }).verifyAttestation(quote)).toEqual({ ok: true, enclave: { address: VECTORS.signer, pqPublicKey: null, release: null, config: null } });
    expect(asked).toEqual([false, true]);
  });
});
