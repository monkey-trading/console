/**
 * The histories the node's version 2 answers and frames named, held beside what the console verified. An answer or frame of one signer
 * epoch that names a history other than the published log's is evidence against the enclave's key, so the console keeps what each one
 * named for a later export. Nothing here is shown to a trader.
 */

import type { AnswerHistory } from "./verifier";

/** Where a verified history came from: an answer to a request, or a frame of a stream connection. */
export type EvidenceSource =
  | { kind: "answer"; method: string; pathAndQuery: string; seq: number | null }
  | { kind: "frame"; pathAndQuery: string; n: number };

/** One verified answer or frame and the history it named, with the node's signed time of it, in milliseconds. */
export interface Evidence {
  source: EvidenceSource;
  timeMs: number;
  history: AnswerHistory;
}

/** The most histories held; the oldest go first, so a long visit never grows without bound. */
export const EVIDENCE_LIMIT = 1_000;

/** A bounded list of the histories verified answers and frames named, oldest first. */
export class HistoryEvidence {
  private readonly held: Evidence[] = [];

  /** Holds `evidence`, dropping the oldest once more than `EVIDENCE_LIMIT` are held. */
  record(evidence: Evidence): void {
    this.held.push(evidence);
    if (this.held.length > EVIDENCE_LIMIT) this.held.splice(0, this.held.length - EVIDENCE_LIMIT);
  }

  /** What is held now, oldest first. */
  all(): readonly Evidence[] {
    return [...this.held];
  }
}
