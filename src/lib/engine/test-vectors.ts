/**
 * Tests only: the engine's known-answer vectors (engine-wire's `vectors.json`, signed by the
 * published mock enclave identity's ECDSA key and ML-DSA seed) and the real verifier loaded from the
 * vendored `.wasm`, so the console's handling of tampered, replayed and misdirected answers runs
 * against real signatures.
 */

import { readFile } from "node:fs/promises";

import vectors from "./wire-vectors.json";
import { loadVerifier } from "./load-verifier";
import type { Verifier } from "./verifier";
import type { SignedFrame } from "./wire";

interface VectorResponse {
  name: string; chain_id: number; vault: string; challenge: string; method: string; path_and_query: string; request_body: string;
  status: number; time_ms: number; head_seq: number; body: string; signature: string; pq_signature: string | null; error: string | null;
}
/** What a version 2 answer names: the epoch, turn and position, and the log head's seq and prefix. */
interface VectorHead { epoch: number; turn: number; position: number; seq: number; prefix: string }
interface VectorResponseV2 extends VectorResponse { head: VectorHead; inner: string; digest: string }
interface VectorConnectionV2 extends VectorConnection { history: VectorHead | null; verified: number | null }
interface VectorConnection {
  name: string; chain_id: number; vault: string; challenge: string; path_and_query: string; error: string | null; frames: SignedFrame[];
  /** Each frame's arrival on the verifier's monotonic clock, and the server's heartbeat interval the deadline is measured with. */
  arrivals: number[]; heartbeat_interval_ms: number;
  /** The last frame a chain point confirmed, the newest log message's offset it holds, and the first and last frames left unconfirmed. */
  confirmed: number | null; confirmed_offset: string | null; unconfirmed: [number, number] | null;
  /** A bare chain point over the last frame, and its arrival. */
  point?: { type: "point"; n: number; pq: string }; point_arrival?: number;
}

// The JSON's own shape; its `point` and `unconfirmed` read as these literal types.
export const VECTORS = vectors as unknown as {
  signer: string; pq_public_key: string; responses: VectorResponse[]; connections: VectorConnection[]; responses_v2: VectorResponseV2[]; connections_v2: VectorConnectionV2[];
};

export function vectorResponse(name: string): VectorResponse {
  const found = VECTORS.responses.find((r) => r.name === name);
  if (!found) throw new Error(`no vector response named ${name}`);
  return found;
}

export function vectorResponseV2(name: string): VectorResponseV2 {
  const found = VECTORS.responses_v2.find((r) => r.name === name);
  if (!found) throw new Error(`no vector version 2 response named ${name}`);
  return found;
}

export function vectorConnectionV2(name: string): VectorConnectionV2 {
  const found = VECTORS.connections_v2.find((c) => c.name === name);
  if (!found) throw new Error(`no vector version 2 connection named ${name}`);
  return found;
}

export function vectorConnection(name: string): VectorConnection {
  const found = VECTORS.connections.find((c) => c.name === name);
  if (!found) throw new Error(`no vector connection named ${name}`);
  return found;
}

/** The vendored `.wasm` bytes. */
export const readWasm = async () => new Uint8Array(await readFile(new URL("../../../public/engine-verify/engine_verify_bg.wasm", import.meta.url)));

/** The glue, from the app's public directory as the browser imports it. */
export const loadGlue = () => import("../../../public/engine-verify/engine_verify.js");

/** The real verifier, with the dev-only mock entry point unless `allowMock` is false. */
export const realVerifier = (allowMock = true): Promise<Verifier> => loadVerifier({ allowMock, fetchWasm: readWasm, loadGlue });
