/** Tests only: a fake node's version 2 stream frames, signed as the enclave signs them (`engine.frame.v2`), for the real verifier to check. */

import { concat, hexToBytes, keccak256, numberToBytes, sha256, toBytes, type Hex } from "viem";
import { sign } from "viem/accounts";

import { type FakeHead, MOCK_ENCLAVE_KEY, MOCK_PQ_SEED, pqSign } from "./test-kit";

export interface FakeFrame {
  /** The opening request's path and query, as sent, and the connection's challenge. */
  challenge: string;
  pathAndQuery: string;
  n: number;
  time: number;
  /** The message, as the JSON text that is signed. */
  msg: string;
  head: FakeHead;
  /** The previous frame's digest; null for frame 0. */
  previous: Hex | null;
  /** Whether the frame is a chain point, which carries the ML-DSA signature. */
  chainPoint?: boolean;
}

/**
 * Signs version 2 frames of `deployment` as the enclave holding `key` and `pqSeed` does: the digest is the keccak-256 hash of the tag,
 * the chain, the vault, the five fields of the head and the hash of what version 1 binds.
 */
export function enclaveFrames(deployment: { chainId: number; vault: string }, key: Hex = MOCK_ENCLAVE_KEY, pqSeed: Hex = MOCK_PQ_SEED) {
  const digest = (frame: FakeFrame): Hex => {
    const inner = keccak256(concat([
      hexToBytes(`0x${frame.challenge}`), sha256(concat([toBytes("GET"), new Uint8Array([0]), toBytes(frame.pathAndQuery)]), "bytes"), frame.previous === null ? new Uint8Array(32) : hexToBytes(frame.previous),
      numberToBytes(frame.n, { size: 8 }), numberToBytes(frame.time, { size: 8 }), sha256(toBytes(frame.msg), "bytes"),
    ]), "bytes");
    const { head } = frame;
    return keccak256(concat([
      toBytes("engine.frame.v2"), numberToBytes(deployment.chainId, { size: 8 }), hexToBytes(deployment.vault as Hex), numberToBytes(head.epoch, { size: 8 }), numberToBytes(head.turn, { size: 8 }),
      numberToBytes(head.position, { size: 2 }), numberToBytes(head.seq, { size: 8 }), hexToBytes(head.prefix), inner,
    ]));
  };
  return {
    digest,
    /** The frame as the server sends it, and its digest, which the next frame chains to. */
    frame: async (frame: FakeFrame): Promise<{ text: string; digest: Hex }> => {
      const hash = digest(frame);
      const { head } = frame;
      const body = { v: 3, n: frame.n, time: frame.time, head, msg: frame.msg, sig: await sign({ hash, privateKey: key, to: "hex" }) };
      return { text: JSON.stringify(frame.chainPoint === true ? { ...body, pq: pqSign(pqSeed, hash) } : body), digest: hash };
    },
    /** The bare chain point that confirms the frame with `digest` and every frame before it. */
    point: (n: number, frameDigest: Hex): string => JSON.stringify({ type: "point", n, pq: pqSign(pqSeed, frameDigest) }),
  };
}
