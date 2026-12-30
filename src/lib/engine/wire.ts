/** The node's signed-answer wire format: header names, the challenge, and the stream envelope (engine-wire). */

import { noticeOf, type StatusNotice } from "./notice-types";
import type { ServerStatus } from "./status-types";
import type { MarketQuote, SignedWithdrawal, StreamMessage } from "./types";

export const CHALLENGE_HEADER = "X-Engine-Challenge";
export const SIGNATURE_HEADER = "X-Engine-Signature";
/** The enclave's ML-DSA-65 signature over the same digest, which every answer needs beside its ECDSA signature. */
export const PQ_SIGNATURE_HEADER = "X-Engine-Signature-PQ";
export const TIME_HEADER = "X-Engine-Time";
export const SEQ_HEADER = "X-Engine-Seq";
/** The request header that asks for a version 2 answer, which the answer repeats beside the five that name its history. */
export const VERSION_HEADER = "X-Engine-Version";
export const EPOCH_HEADER = "X-Engine-Epoch";
export const TURN_HEADER = "X-Engine-Turn";
export const POSITION_HEADER = "X-Engine-Position";
export const HISTORY_SEQ_HEADER = "X-Engine-History-Seq";
export const PREFIX_HEADER = "X-Engine-Prefix";

const CHALLENGE_HEX = /^[0-9a-f]{64}$/;

/** A fresh 32-byte challenge as 64 lowercase hex characters, from the browser's random source. */
export function newChallenge(fill: (bytes: Uint8Array) => void = (bytes) => void crypto.getRandomValues(bytes)): string {
  const bytes = new Uint8Array(32);
  fill(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isChallenge(value: string): boolean {
  return CHALLENGE_HEX.test(value);
}

/**
 * One frame of a signed stream connection: `msg` is the message as the JSON text that was signed, and `pq`, on a chain point, the
 * ML-DSA-65 signature that confirms it and every frame before it. The verifier decides which versions the expected identity takes.
 */
export interface SignedFrame {
  /** 1 or 2 on a version 1 connection; 3 on a version 2 connection, where the frame also names its history in `head`. */
  v: 1 | 2 | 3;
  n: number;
  time: number;
  msg: string;
  sig: string;
  pq?: string;
  /** On a version 2 frame (`v: 3`), the history it names, which the verifier checks. */
  head?: object;
}

/** A signed heartbeat: `head` is the last log offset the node has flushed, or null before the first. */
export interface Heartbeat {
  type: "heartbeat";
  head: string | null;
}

/** Reads one WebSocket text frame as a signed envelope; null when it is not one. */
export function parseSignedFrame(text: string): SignedFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, n, time, msg, sig, pq, head } = value as Record<string, unknown>;
  if ((v !== 1 && v !== 2 && v !== 3) || !Number.isSafeInteger(n) || !Number.isSafeInteger(time) || typeof msg !== "string" || typeof sig !== "string") return null;
  if (pq !== undefined && typeof pq !== "string") return null;
  // A version 2 frame names its history; one that names none is no frame, and the verifier checks what it names.
  if (v === 3 && (typeof head !== "object" || head === null || Array.isArray(head))) return null;
  return { v, n: n as number, time: time as number, msg, sig, ...(pq === undefined ? {} : { pq }), ...(v === 3 ? { head: head as object } : {}) };
}

/** A refusal of the connection's `quotes` op: an uncredited account, an unknown market, too many markets. */
export interface QuoteError {
  type: "quote_error";
  error: string;
}

/** A signed withdrawal entry of the log, at its offset. */
export type WithdrawalEntry = SignedWithdrawal & { type: "withdrawal"; offset: string };

/** A signed checkpoint entry of the log; the console reads where it sits and the root it commits to. */
export interface CheckpointEntry {
  type: "checkpoint";
  offset: string;
  seq: number;
  /** The 0x-prefixed keccak-256 state root the enclave signed at `seq`. */
  root: string;
}

/** The server's operating state, sent on a `status=1` connection when it opens and each time it changes. */
export type StatusFrame = ServerStatus & { type: "status" };

/** The operator's status notice, sent on a `notice=1` connection when it opens and each time it changes. */
export interface NoticeFrame {
  type: "notice";
  notice: StatusNotice | null;
}

/** The server's last frame when it ends a connection while it can still sign, such as when it stops: a chain point. */
export interface CloseFrame {
  type: "close";
  reason: string;
}

/**
 * An entry of the PQ-covered log that the console steps past, at its offset: a signer's ML-DSA-65 seal over the commands (`pq`), the
 * enclave's journal MAC (`mac`), or a signer's ML-DSA-65 key before its first seal in a segment (`signer`).
 */
export interface JournalEntry {
  type: "pq" | "mac" | "signer";
  offset: string;
}

export type FrameMessage = StreamMessage | Heartbeat | MarketQuote | QuoteError | WithdrawalEntry | CheckpointEntry | JournalEntry | StatusFrame | NoticeFrame | CloseFrame;

/** Reads a verified frame's message: a log entry, a heartbeat, a quote, the server's status or the operator's notice, or its close; null for any other shape. A journal entry keeps only its offset. */
export function parseFrameMessage(msg: string): FrameMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(msg);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { type } = value as { type?: unknown };
  if (type === "heartbeat") {
    const { head } = value as { head?: unknown };
    return head === null || typeof head === "string" ? { type, head } : null;
  }
  if (type === "quote_error") {
    const { error } = value as { error?: unknown };
    return typeof error === "string" ? { type, error } : null;
  }
  if (type === "notice") {
    const notice = noticeOf(value);
    return notice === undefined ? null : { type, notice };
  }
  if (type === "close") {
    const { reason } = value as { reason?: unknown };
    return typeof reason === "string" ? { type, reason } : null;
  }
  if (type === "pq" || type === "mac" || type === "signer") {
    const { offset } = value as { offset?: unknown };
    return typeof offset === "string" ? { type, offset } : null;
  }
  // The enclave signed these, so past their tag their shape is the engine's.
  if (type === "command" || type === "quote" || type === "withdrawal" || type === "checkpoint" || type === "status") return value as FrameMessage;
  return null;
}
