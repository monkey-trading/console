/** What the signed stream needs from the client: the node's origin and deployment, the verifier and trust, the browser's socket and clocks, and where each message goes. */

import type { FeedStatus } from "./attestation";
import type { StatusNotice } from "./notice-types";
import type { ServerStatus } from "./status-types";
import type { NodeTrust } from "./trust";
import type { Address, MarketId, MarketQuote, SignedWithdrawal, StreamMessage } from "./types";
import type { HistoryEvidence } from "./history-evidence";
import type { Verifier } from "./verifier";
import type { CheckpointEntry } from "./wire";

export interface Scheduler {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The part of a WebSocket the stream uses. */
export type Socket = Pick<WebSocket, "onopen" | "onmessage" | "onclose" | "onerror" | "close" | "send">;

/** The account and markets whose executable quotes the connection asks for. */
export interface QuoteRequest {
  account: Address;
  markets: MarketId[];
}

export interface StreamDeps {
  /** `wss://host[:port]`. */
  origin: string;
  chainId: number;
  vault: string;
  heartbeatMs: number;
  /** The version the connection is opened for: 2 adds `version=2` to its query and takes only version 2 frames. */
  answerVersion: 1 | 2;
  /** Where the history each verified version 2 frame names is held. */
  evidence: HistoryEvidence;
  /** The verifier, loaded by the time a connection opens. */
  verifier(): Verifier;
  trust: NodeTrust;
  openSocket(url: string): Socket;
  scheduler: Scheduler;
  nowMs(): number;
  /** The page's monotonic clock (`performance.now()`), which a frame's wait for its chain point is measured on. */
  monotonicMs(): number;
  challenge(): string;
  onMessage(message: StreamMessage): void;
  /** A command once a chain point has confirmed it: what only a confirmed message may change, such as the house's parameters, reads it. */
  onConfirmedCommand(message: StreamMessage): void;
  /**
   * Log messages shown that no chain point confirmed and no later connection sent again: what they showed is withdrawn. `fromMs` is the
   * earliest sequenced time a command among them carries, null when none is a command.
   */
  onUnconfirmed(withdrawn: { offsets: readonly string[]; fromMs: number | null }): void;
  /** An executable quote for the account the connection asked about. */
  onQuote(quote: MarketQuote): void;
  /** The node refused the connection's quote request. */
  onQuoteError(error: string): void;
  /** A signed withdrawal authorization, for any account, once a chain point has confirmed it. */
  onWithdrawal(withdrawal: SignedWithdrawal): void;
  /** A signed checkpoint the stream carried, once a chain point has confirmed it: the state root the enclave committed at `seq`. */
  onCheckpoint(checkpoint: CheckpointEntry): void;
  /** Whether a connection asks for the server's operating state, once the node is trusted: false for a node that predates it, which refuses the query. Never rejects. */
  statusFrames(): Promise<boolean>;
  /** The server's operating state, when a connection opens and each time it changes. */
  onStatus(status: ServerStatus): void;
  /** `GET /v1/notice`, signed. */
  readNotice(): Promise<unknown>;
  /** The operator's status notice, or null for none: read before a connection opens, then when it opens and each time it changes. */
  onNotice(notice: StatusNotice | null): void;
  /** `time` is the signed time of the frame that made the feed live, or, as it goes stale, of the last frame a chain point confirmed, the device's before one. */
  onFeed(status: FeedStatus, time?: number): void;
  /** Why a connection was dropped, for the log of what the user is told. */
  onProblem(reason: string): void;
}
