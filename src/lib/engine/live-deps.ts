/** What the live client needs from the browser and the build: the node's origins and deployment, the verifier, the pinned releases, and the browser's fetch, socket and clocks. */

import type { HistoryEvidence } from "./history-evidence";
import type { PinnedRelease } from "./manifests";
import type { Scheduler, Socket } from "./live-stream";
import type { Verifier } from "./verifier";

export interface LiveDeps {
  /** The node's `https://` origin. */
  origin: string;
  /** The node's `wss://` origin. */
  streamOrigin: string;
  chainId: number;
  vault: string;
  heartbeatMs: number;
  /** The version of signed answer and stream frame the deployment asks this node for; 1 when absent. At 2 the client never reads the node in version 1. */
  answerVersion?: 1 | 2;
  /**
   * Where the histories that verified version 2 answers and frames name are held. When it is absent, the client holds them in a store of its own.
   * A store given here outlives the client, so it survives a move to another node.
   */
  evidence?: HistoryEvidence;
  /** Loads the verifier; called once, when the node is first trusted. */
  loadVerifier(): Promise<Verifier>;
  /** The releases this build pins. */
  releases: readonly PinnedRelease[];
  /** A dev build's stand-ins for the launch digest a mock quote cannot measure. */
  devDigests?: readonly string[];
  acceptsMock: boolean;
  fetch: typeof fetch;
  openSocket(url: string): Socket;
  scheduler: Scheduler;
  nowMs(): number;
  /** The page's monotonic clock (`performance.now()`), which a stream frame's wait for its chain point is measured on. */
  monotonicMs(): number;
  challenge?: () => string;
  /** A signal that aborts a read of the node when it stalls; ten seconds by default. */
  signal?: () => AbortSignal;
}
