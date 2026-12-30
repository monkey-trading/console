/** What the chart's archive-scan reads of the log share: their dependencies and the order of log offsets. */

import type { HistoryEvidence } from "./history-evidence";
import type { Scheduler, Socket } from "./live-stream";
import type { EnclaveIdentity, Verifier } from "./verifier";

export interface ScanDeps {
  /** `wss://host[:port]`. */
  origin: string;
  chainId: number;
  vault: string;
  signer: EnclaveIdentity;
  verifier: Verifier;
  /** The node's heartbeat interval, which bounds a frame's wait for its chain point. */
  heartbeatMs: number;
  /** The version the scan's connection is opened for, as for the stream's. */
  answerVersion: 1 | 2;
  /** Where the history each verified version 2 frame names is held. */
  evidence: HistoryEvidence;
  openSocket(url: string): Socket;
  scheduler: Scheduler;
  /** The page's monotonic clock, which a frame's wait for its chain point is measured on. */
  monotonicMs(): number;
  challenge(): string;
}

/** A log offset `<seq>:<index>` as a pair that orders like the log. */
export function position(offset: string): [number, number] {
  const [seq = "", index = ""] = offset.split(":");
  return [Number(seq), Number(index)];
}

export const atOrPast = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]);
