/** Tests for the fake node's version 2 frames: the real verifier takes them as the enclave's, so the digest the fake signs is the engine's. */

import { describe, expect, it } from "vitest";

import { HistoryEvidence } from "./history-evidence";
import { MOCK_PQ_KEY_ID } from "./test-kit";
import { enclaveFrames } from "./test-frames";
import { loadGlue, readWasm, VECTORS, vectorConnectionV2 } from "./test-vectors";
import { createWasmVerifier } from "./wasm-verifier";

const glue = await loadGlue();
await glue.default({ module_or_path: await readWasm() });
const verifier = createWasmVerifier(glue, { allowMock: true });
const connection = vectorConnectionV2("three frames naming their history");
const SIGNER = { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: VECTORS.pq_public_key };
const HEAD = { epoch: 3, turn: 9, position: 2, seq: 77, prefix: `0x${"ab".repeat(32)}` } as const;
const CHALLENGE = "cd".repeat(32);
const PATH = `/v1/stream?signed=1&version=2&challenge=${CHALLENGE}`;
const frames = enclaveFrames({ chainId: connection.chain_id, vault: connection.vault });

/** A connection of the fake node's frames, the last a chain point, checked by the real verifier at the arrivals given. */
async function connect() {
  const checker = verifier.openFrames({ signer: SIGNER, chainId: connection.chain_id, vault: connection.vault, challenge: CHALLENGE, pathAndQuery: PATH, heartbeatMs: 1_000, version: 2 });
  const first = await frames.frame({ challenge: CHALLENGE, pathAndQuery: PATH, n: 0, time: 1_000, msg: '{"type":"heartbeat","head":null}', head: HEAD, previous: null });
  const second = await frames.frame({ challenge: CHALLENGE, pathAndQuery: PATH, n: 1, time: 1_100, msg: '{"type":"heartbeat","head":null}', head: HEAD, previous: first.digest, chainPoint: true });
  return { checker, first, second };
}

describe("the fake node's version 2 frames", () => {
  it("verify under the attested identity, name the history they were signed with, and are confirmed by a chain point", async () => {
    const { checker, first, second } = await connect();
    expect(checker.verify(first.text, 0).ok).toBe(true);
    expect(checker.waiting()).toBe(true);
    expect(checker.verify(second.text, 100).ok).toBe(true);
    expect(checker.waiting()).toBe(false);
    expect(checker.history()?.head).toEqual({ epoch: "3", turn: "9", position: 2, seq: "77", prefix: HEAD.prefix });
  });

  it("are refused once their head was altered, or when they chain to another frame", async () => {
    const { checker, first } = await connect();
    const altered = JSON.stringify({ ...(JSON.parse(first.text) as object), head: { ...HEAD, seq: 78 } });
    expect(checker.verify(altered, 0).ok).toBe(false);
    const other = verifier.openFrames({ signer: SIGNER, chainId: connection.chain_id, vault: connection.vault, challenge: CHALLENGE, pathAndQuery: PATH, heartbeatMs: 1_000, version: 2 });
    const stray = await frames.frame({ challenge: CHALLENGE, pathAndQuery: PATH, n: 0, time: 1_000, msg: "{}", head: HEAD, previous: `0x${"11".repeat(32)}` });
    expect(other.verify(stray.text, 0).ok).toBe(false);
  });

  it("are held with their signatures, and the history a chain point's frame names replaces an earlier one without an ML-DSA half", async () => {
    const { first, second } = await connect();
    const held = new HistoryEvidence();
    const record = (text: string, n: number) => {
      const frame = JSON.parse(text) as { sig: string; pq?: string; time: number };
      held.record({ source: { kind: "frame", pathAndQuery: PATH, n, text }, timeMs: frame.time, signer: SIGNER, history: { head: { epoch: "3", turn: "9", position: 2, seq: "77", prefix: HEAD.prefix }, inner: `0x${"22".repeat(32)}` }, signatures: { ecdsa: frame.sig, pq: frame.pq ?? null } });
    };
    record(first.text, 0);
    record(second.text, 1);
    expect(held.all()).toHaveLength(1);
    expect(held.all()[0]?.signatures.pq).toEqual(expect.any(String));
  });
});
