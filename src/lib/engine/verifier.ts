/**
 * What the console needs from the engine's browser verifier (`engine-verify` and `engine-wire`,
 * built for WebAssembly): the attestation check, the signed-response check, and the signed-frame
 * check. The console never computes a digest or recovers a signature itself; it passes the texts,
 * header values and bodies exactly as received.
 */

import type { SignerPair } from "./signer-pair";

export type Verdict<T> = ({ ok: true } & T) | { ok: false; reason: string };

/**
 * The identity whose signatures the console requires on a node's answers and frames: the enclave's
 * signer pair and its ML-DSA-65 key. Both signatures are required because the verified attestation names
 * the key, never because an answer carries one.
 */
export interface EnclaveIdentity extends SignerPair {
  /** The ML-DSA-65 public key in standard base64, whose id is `pqKeyId`. */
  pqPublicKey: string;
}

/** What a verified attestation says about the enclave. */
export interface AttestedEnclave extends EnclaveIdentity {
  /** The release manifest that admitted the quote; null for a mock attestation. */
  release: string | null;
  config: string | null;
}

export interface AttestationInput {
  /** The `/v1/attestation` JSON text. */
  attestation: string;
  /** The pinned `release.toml` texts. */
  manifests: readonly string[];
  /** The `/v1/attestation/collateral` JSON text. */
  collateral: string;
  nowMs: number;
}

/** A signed response as the console received it, with the request it answers. */
export interface ResponseInput {
  signer: EnclaveIdentity;
  chainId: number;
  vault: string;
  /** The challenge this client sent, never the one the response echoes. */
  challenge: string;
  method: string;
  pathAndQuery: string;
  requestBody: Uint8Array;
  status: number;
  /** The five `X-Engine-*` header values, null when absent. */
  signature: string | null;
  pqSignature: string | null;
  time: string | null;
  seq: string | null;
  echoedChallenge: string | null;
  body: Uint8Array;
}

/** What a verified response's signature vouches for besides its body. */
export interface VerifiedResponse {
  /** The node's time when it answered, in milliseconds. */
  timeMs: number;
}

/**
 * The history a version 2 answer or frame names, as the enclave signed it: the vault's signer epoch, the operator turn it holds and its
 * position in the turn (both 0 while none runs), and the log head with its cumulative command prefix. The numbers are decimal text, since
 * a u64 does not always fit a JavaScript number.
 */
export interface HistoryHead {
  epoch: string;
  turn: string;
  position: number;
  seq: string;
  /** `0x` and 64 lowercase hex digits. */
  prefix: string;
}

/** What a verified version 2 answer or frame names beside its body: the history, and the hash of everything else it binds, which a fault proof takes beside it. */
export interface AnswerHistory {
  head: HistoryHead;
  inner: string;
}

/** A version 2 answer as the console received it: a signed response with the five headers that name its history, null when absent. */
export interface ResponseInputV2 extends ResponseInput {
  epoch: string | null;
  turn: string | null;
  position: string | null;
  historySeq: string | null;
  prefix: string | null;
}

/** The connection a stream's frames belong to. */
export interface FrameConnection {
  signer: EnclaveIdentity;
  chainId: number;
  vault: string;
  challenge: string;
  /** The path and query of the request that opened the connection, as sent. */
  pathAndQuery: string;
  /** The node's heartbeat interval, which with 2 s bounds how long a frame may wait for its chain point. */
  heartbeatMs: number;
  /** The version the connection was opened for: 2 takes only version 2 frames, each naming its history, and refuses a version 1 frame. */
  version: 1 | 2;
}

/**
 * Checks one connection's frames in the order received, each at its arrival on the page's monotonic
 * clock: ECDSA on every frame and an ML-DSA chain point after it within its deadline. Once a frame, a point or the deadline fails, so does every later call.
 */
export interface FrameChecker {
  /** `text` is the frame as received; the verdict carries its message as JSON text. */
  verify(text: string, nowMs: number): Verdict<{ msg: string }>;
  /** `text` is a bare chain point (`{"type":"point",…}`), which confirms the last frame and every frame before it. */
  confirmPoint(text: string, nowMs: number): Verdict<object>;
  /** Fails once the oldest unconfirmed frame has waited past its deadline; run on a timer, so a silent connection fails too. */
  check(nowMs: number): Verdict<object>;
  /** Whether a frame verified since the last chain point waits for one. */
  waiting(): boolean;
  /** The history the last verified frame names, with its inner hash; null on a version 1 connection and before a frame. */
  history(): AnswerHistory | null;
  /** Releases the checker once its connection has ended. */
  free(): void;
}

export interface Verifier {
  verifyAttestation(input: AttestationInput): Verdict<{ enclave: AttestedEnclave }>;
  /**
   * Development only: reads a mock attestation, which proves no enclave. Absent from the verifier of
   * a build that must never accept one, so such a build cannot call it.
   */
  verifyMockAttestation?: (attestation: string) => Verdict<{ enclave: AttestedEnclave }>;
  verifyResponse(input: ResponseInput): Verdict<{ response: VerifiedResponse }>;
  /** As `verifyResponse` for an answer the console asked to be in version 2: one that names no history, or whose history headers are missing, is refused. */
  verifyResponseV2(input: ResponseInputV2): Verdict<{ response: VerifiedResponse; history: AnswerHistory }>;
  openFrames(connection: FrameConnection): FrameChecker;
}
