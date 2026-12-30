/**
 * The histories the node's version 2 answers and frames named, held beside the signatures that cover them. An answer or frame of one
 * signer epoch that names a history other than the published log's is evidence against the enclave's key, and a fault proof takes the
 * history, the inner hash and both signature halves, so the console keeps all of them, and the bare chain points that confirm frames,
 * for a later export. Nothing here is shown to a trader.
 */

import type { AnswerHistory } from "./verifier";

/** Where a verified history came from: an answer to a request, or a frame of a stream connection with its text as received. */
export type EvidenceSource =
  | { kind: "answer"; method: string; pathAndQuery: string; seq: number | null }
  | { kind: "frame"; pathAndQuery: string; n: number; text: string };

/** The signature halves that cover an answer or a frame, as received; null where the artefact carries none (a frame between chain points has no ML-DSA half). */
export interface EvidenceSignatures {
  ecdsa: string | null;
  pq: string | null;
}

/** One verified answer or frame: the history it named, the key that signed it and the signatures, with the node's signed time of it in milliseconds. */
export interface Evidence {
  source: EvidenceSource;
  timeMs: number;
  signer: { address: string; pqKeyId: string };
  history: AnswerHistory;
  signatures: EvidenceSignatures;
}

/** A bare chain point as received, which confirms the last frame of its connection and every frame before it. */
export interface HeldPoint {
  pathAndQuery: string;
  text: string;
}

/** The most distinct histories held, and the most bare chain points; the oldest go first, so a long visit never grows without bound. */
export const EVIDENCE_LIMIT = 1_000;
export const POINT_LIMIT = 256;

/** The key of a history: two artefacts naming one hold the same claim, and only two naming another at one seq conflict. */
const keyOf = ({ head }: AnswerHistory): string => `${head.epoch}:${head.turn}:${head.position}:${head.seq}:${head.prefix}`;

/**
 * A bounded record of the histories verified answers and frames named. One artefact is held for each distinct history, the first seen,
 * unless a later one carries the ML-DSA half that the first lacks, since a conflict proves nothing without it that pays.
 */
export class HistoryEvidence {
  private readonly held = new Map<string, Evidence>();
  private readonly points: HeldPoint[] = [];

  /** Holds `evidence` unless its history is already held with an ML-DSA signature, or with `evidence` lacking one. */
  record(evidence: Evidence): void {
    const key = keyOf(evidence.history);
    const earlier = this.held.get(key);
    if (earlier !== undefined && (earlier.signatures.pq !== null || evidence.signatures.pq === null)) return;
    this.held.set(key, evidence);
    if (this.held.size > EVIDENCE_LIMIT) {
      const oldest = this.held.keys().next();
      if (oldest.done !== true) this.held.delete(oldest.value);
    }
  }

  /** Holds a bare chain point of a connection. */
  point(held: HeldPoint): void {
    this.points.push(held);
    if (this.points.length > POINT_LIMIT) this.points.splice(0, this.points.length - POINT_LIMIT);
  }

  /** The histories held, oldest first. */
  all(): readonly Evidence[] {
    return [...this.held.values()];
  }

  /** The bare chain points held, oldest first. */
  chainPoints(): readonly HeldPoint[] {
    return [...this.points];
  }
}
