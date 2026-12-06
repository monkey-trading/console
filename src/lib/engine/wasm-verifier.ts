/** The engine's browser verifier, wrapped to the console's `Verifier` interface. */

import type * as Glue from "../../../public/engine-verify/engine_verify";
import type { EnclaveIdentity, FrameChecker, FrameConnection, Verdict, Verifier } from "./verifier";

/** The module `wasm-bindgen` generated, after `init` ran. */
export type VerifierModule = typeof Glue;

/** What the build lets the verifier accept. */
export interface VerifierSettings {
  /** Whether it may read a mock attestation: a dev build only. */
  allowMock: boolean;
  /** Whether the build is for the alpha deployment, whose releases attest no ML-DSA key: only then is an identity without one accepted. */
  alphaClassical: boolean;
}

/** Why an identity without an ML-DSA key is refused outside the alpha deployment's build. */
export const CLASSICAL_REFUSED = "The server's verification data does not include a post-quantum signing key, which this version of the app requires. The server cannot be verified.";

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
 * never accept a mock attestation. Outside `settings.alphaClassical`, every identity carries an
 * ML-DSA key and every answer and frame is held to both signatures.
 */
export function createWasmVerifier(wasm: VerifierModule, settings: VerifierSettings): Verifier {
  const enclave = (attested: Glue.VerifiedAttestation) => {
    const pqPublicKey = attested.pqPublicKey ?? null;
    if (pqPublicKey === null && !settings.alphaClassical) throw new Error(CLASSICAL_REFUSED);
    return { enclave: { address: attested.enclaveAddress, pqPublicKey, release: attested.releaseName ?? null, config: attested.configName ?? null } };
  };
  /** The signer `identity` must have signed as; one without a key verifies only in the alpha's build, which the attestation checks above already hold it to. */
  const expected = (identity: EnclaveIdentity, chainId: number, vault: string, challenge: string) => {
    if (identity.pqPublicKey !== null) return new wasm.ExpectedSigner(identity.address, identity.pqPublicKey, BigInt(chainId), vault, challenge);
    if (!settings.alphaClassical) throw new Error(CLASSICAL_REFUSED);
    return wasm.ExpectedSigner.classicalOnly(identity.address, BigInt(chainId), vault, challenge);
  };
  const verifier: Verifier = {
    verifyAttestation: (input) => judge(() => enclave(wasm.verifyAttestation(input.attestation, [...input.manifests], input.collateral, input.nowMs, null, settings.alphaClassical))),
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

/** A frame checker for `connection`; a signer the build refuses gives a checker that refuses every frame. */
function openFrames(wasm: VerifierModule, connection: FrameConnection, signer: () => Glue.ExpectedSigner): FrameChecker {
  let frames: Glue.FrameVerifier;
  try {
    const expected = signer();
    // The verifier keeps its own copy of the identity.
    frames = new wasm.FrameVerifier(expected, connection.pathAndQuery, connection.heartbeatMs);
    expected.free();
  } catch (error) {
    const refused = refusal(error);
    return { verify: () => refused, confirmPoint: () => refused, check: () => refused, confirmedOffset: () => null, waiting: () => false, free: () => {} };
  }
  return {
    verify: (text, nowMs) => judge(() => ({ msg: frames.verifyFrame(text, nowMs) })),
    confirmPoint: (text, nowMs) => judge(() => (frames.confirmPoint(text, nowMs), {})),
    check: (nowMs) => judge(() => (frames.check(nowMs), {})),
    confirmedOffset: () => frames.confirmedOffset ?? null,
    waiting: () => frames.unconfirmedFrom !== undefined,
    free: () => frames.free(),
  };
}
