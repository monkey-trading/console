/**
 * What the console needs from the engine's browser verifier (`engine-verify` and `engine-wire`,
 * built for WebAssembly): the attestation check, the signed-response check, and the signed-frame
 * check. The console never computes a digest or recovers a signature itself; it passes the texts,
 * header values and bodies exactly as received.
 */

export type Verdict<T> = ({ ok: true } & T) | { ok: false; reason: string };

/**
 * The identity whose signatures the console requires on a node's answers and frames: the enclave's
 * address and its ML-DSA-65 key. Both signatures are required because the verified attestation names
 * the key, never because an answer carries one; the key is null only for the alpha deployment's
 * identity, which only a build for that deployment accepts, and whose answers carry ECDSA alone.
 */
export interface EnclaveIdentity {
  /** `0x` and 40 lowercase hex digits. */
  address: string;
  /** The ML-DSA-65 public key in standard base64; null only for the alpha deployment's identity. */
  pqPublicKey: string | null;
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
}

/**
 * Checks one connection's frames in the order received, each at its arrival on the page's monotonic
 * clock: ECDSA on every frame and, for a hybrid identity, an ML-DSA chain point after it within its
 * deadline. Once a frame, a point or the deadline fails, so does every later call.
 */
export interface FrameChecker {
  /** `text` is the frame as received; the verdict carries its message as JSON text. */
  verify(text: string, nowMs: number): Verdict<{ msg: string }>;
  /** `text` is a bare chain point (`{"type":"point",…}`), which confirms the last frame and every frame before it. */
  confirmPoint(text: string, nowMs: number): Verdict<object>;
  /** Fails once the oldest unconfirmed frame has waited past its deadline; run on a timer, so a silent connection fails too. */
  check(nowMs: number): Verdict<object>;
  /** The offset of the newest log message a chain point confirmed, which a connection that ends is resumed after; null before one. */
  confirmedOffset(): string | null;
  /** Whether a frame verified since the last chain point waits for one. */
  waiting(): boolean;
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
  openFrames(connection: FrameConnection): FrameChecker;
}
