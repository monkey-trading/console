/**
 * The histories that the node's version 2 answers and frames named, held with the signatures that cover them.
 * One of these that names a history other than the published log's is evidence against the enclave's key.
 * A fault proof takes the history, its inner hash and both signature halves, so the console keeps all of them for a later export.
 * Nothing here is shown to a trader.
 */

import type { AnswerHistory } from "./verifier";

/** Where a verified history came from: an answer to a request, or a frame of a stream connection. */
export type EvidenceSource =
  | { kind: "answer"; method: string; pathAndQuery: string; seq: number | null }
  | { kind: "frame"; pathAndQuery: string; n: number };

/**
 * The signature halves that cover an answer or a frame, as received.
 * A half is null when the artefact carries none, as a frame between chain points has no ML-DSA half.
 */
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

/** The most distinct histories held. The oldest go first, so a long visit never grows without bound. */
export const EVIDENCE_LIMIT = 1_000;

/**
 * The key of a history: the signer's address, and the epoch, turn, position, seq and prefix that the signer named.
 * Two artefacts with one key make the same claim.
 * Two artefacts of one signer with the same seq and another prefix are a conflict, so they have different keys.
 */
const keyOf = ({ signer, history: { head } }: Evidence): string => `${signer.address}:${head.epoch}:${head.turn}:${head.position}:${head.seq}:${head.prefix}`;

/**
 * A bounded record of the histories that verified answers and frames named.
 * It holds one artefact for each distinct history, the first one seen.
 * A later artefact of the same history replaces the first when it carries the ML-DSA half that the first lacks.
 * A conflict between two artefacts pays only when both carry that half.
 */
export class HistoryEvidence {
  private readonly held = new Map<string, Evidence>();

  /** Holds `evidence`, unless its history is held already with an ML-DSA signature, or `evidence` has none to add. */
  record(evidence: Evidence): void {
    const key = keyOf(evidence);
    const earlier = this.held.get(key);
    if (earlier !== undefined && (earlier.signatures.pq !== null || evidence.signatures.pq === null)) return;
    this.held.set(key, evidence);
    if (this.held.size > EVIDENCE_LIMIT) {
      const oldest = this.held.keys().next();
      if (oldest.done !== true) this.held.delete(oldest.value);
    }
  }

  /** The histories held, oldest first. */
  all(): readonly Evidence[] {
    return [...this.held.values()];
  }
}
