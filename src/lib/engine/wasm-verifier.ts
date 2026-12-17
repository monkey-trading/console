/** The engine's browser verifier, wrapped to the console's `Verifier` interface. */

import type * as Glue from "../../../public/engine-verify/engine_verify";
import type { EnclaveIdentity, FrameChecker, FrameConnection, Verdict, Verifier } from "./verifier";

/** The module `wasm-bindgen` generated, after `init` ran. */
export type VerifierModule = typeof Glue;

/** What the build lets the verifier accept. */
export interface VerifierSettings {
  /** Whether it may read a mock attestation: a dev build only. */
  allowMock: boolean;
}

/** The verdict of a check that threw: the verifier throws its message as a string; anything else is a defect worth showing as it is. */
const refusal = (error: unknown): { ok: false; reason: string } => ({ ok: false, reason: typeof error === "string" ? error : error instanceof Error ? error.message : "The server verification failed." });

/** Runs a check that throws its message as a string, as the verifier's checks do. */
function judge<T extends object>(check: () => T): Verdict<T> {
  try {
    return { ok: true, ...check() };
  } catch (error) {
    return refusal(error);
  }
}

/**
 * `settings.allowMock` adds the development-only mock entry point; leave it off in a build that must
 * never accept a mock attestation. Every identity carries an ML-DSA key, and every answer and frame is
 * held to both signatures.
 */
export function createWasmVerifier(wasm: VerifierModule, settings: VerifierSettings): Verifier {
  const enclave = (attested: Glue.VerifiedAttestation) => ({
    enclave: { address: attested.enclaveAddress, pqKeyId: attested.pqKeyId, pqPublicKey: attested.pqPublicKey, release: attested.releaseName ?? null, config: attested.configName ?? null },
  });
  /** The signer `identity` must have signed as: its address and ML-DSA key. */
  const expected = (identity: EnclaveIdentity, chainId: number, vault: string, challenge: string) =>
    new wasm.ExpectedSigner(identity.address, identity.pqPublicKey, BigInt(chainId), vault, challenge);
  const verifier: Verifier = {
    verifyAttestation: (input) => judge(() => enclave(wasm.verifyAttestation(input.attestation, [...input.manifests], input.collateral, input.nowMs, null))),
    verifyResponse: (input) =>
      judge(() => {
        const signer = expected(input.signer, input.chainId, input.vault, input.challenge);
        try {
          const verified = wasm.verifyResponse(
            signer, input.method, input.pathAndQuery, input.requestBody, input.status, input.signature, input.pqSignature, input.time, input.seq, input.echoedChallenge, input.body,
          );
          const timeMs = verified.timeMs;
          verified.free();
          return { response: { timeMs } };
        } finally {
          signer.free();
        }
      }),
    openFrames: (connection: FrameConnection) => openFrames(wasm, connection, () => expected(connection.signer, connection.chainId, connection.vault, connection.challenge)),
  };
  return settings.allowMock ? { ...verifier, verifyMockAttestation: (attestation) => judge(() => enclave(wasm.verifyMockAttestation(attestation))) } : verifier;
}

/** A frame checker for `connection`; a signer the verifier cannot read gives a checker that refuses every frame. */
function openFrames(wasm: VerifierModule, connection: FrameConnection, signer: () => Glue.ExpectedSigner): FrameChecker {
  let frames: Glue.FrameVerifier;
  try {
    const expected = signer();
    // The verifier keeps its own copy of the identity.
    frames = new wasm.FrameVerifier(expected, connection.pathAndQuery, connection.heartbeatMs);
    expected.free();
  } catch (error) {
    const refused = refusal(error);
    return { verify: () => refused, confirmPoint: () => refused, check: () => refused, waiting: () => false, free: () => {} };
  }
  return {
    verify: (text, nowMs) => judge(() => ({ msg: frames.verifyFrame(text, nowMs) })),
    confirmPoint: (text, nowMs) => judge(() => (frames.confirmPoint(text, nowMs), {})),
    check: (nowMs) => judge(() => (frames.check(nowMs), {})),
    waiting: () => frames.unconfirmedFrom !== undefined,
    free: () => frames.free(),
  };
}
