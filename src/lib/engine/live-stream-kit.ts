/** Tests only: a signed stream over fake sockets and timers, with the real verifier checking the engine's vector connections. */

import { EngineError } from "./client";
import { HistoryEvidence } from "./history-evidence";
import { dev } from "./live-setup";
import { LiveStream } from "./live-stream";
import { acceptAll, FakeScheduler, FakeSocket, mockAttestation, settle } from "./test-kit";
import type { FeedStatus } from "./attestation";
import type { StatusNotice } from "./notice-types";
import type { ServerStatus } from "./status-types";
import { NodeTrust } from "./trust";
import type { StreamMessage } from "./types";
import type { FrameConnection, Verifier } from "./verifier";
import { VECTORS, vectorConnection, vectorConnectionV2 } from "./test-vectors";

export const connection = vectorConnection("three frames");
/** The vectors' version 2 connection of three frames that name their history. */
export const connectionV2 = vectorConnectionV2("three frames naming their history");
export const HEARTBEAT_MS = 5_000;
const real = dev;
export const OTHER = "0x00000000000000000000000000000000000000aa";

/** A stream for the vector connections' signer, its frames checked under the vectors' opening request; `clock` is the device clock, moved by the test. */
export function setup(options: { connection?: typeof connection; answerVersion?: 1 | 2; address?: () => string; clockMs?: number; clock?: { ms: number }; accept?: boolean; verifier?: Verifier; status?: boolean; notice?: boolean } = {}) {
  const conn = options.connection ?? connection;
  const scheduler = new FakeScheduler();
  const sockets: FakeSocket[] = [];
  const messages: StreamMessage[] = [];
  const feeds: FeedStatus[] = [];
  const feedTimes: (number | undefined)[] = [];
  const problems: string[] = [];
  const statuses: ServerStatus[] = [];
  const notices: (StatusNotice | null)[] = [];
  let noticeReads = 0;
  const opened: FrameConnection[] = [];
  const evidence = new HistoryEvidence();
  // The vectors were opened with `after` first in the query; the client's own path is checked below, and the real verifier checks the vector's.
  const unconfirmed: { offsets: readonly string[]; fromMs: number | null }[] = [];
  /** What reached the handlers that take only confirmed messages, by offset, in order. */
  const confirmed: string[] = [];
  const verifier: Verifier = options.verifier ?? (options.accept
    ? acceptAll
    : { ...real, openFrames: (c) => { opened.push(c); return real.openFrames({ ...c, pathAndQuery: conn.path_and_query }); } });
  const address = options.address ?? (() => VECTORS.signer);
  const trust = new NodeTrust({
    attestation: async () => mockAttestation(address()), collateral: async () => null, verifier: async () => verifier, releases: [], devDigests: [], vaultFacts: () => null, acceptsMock: true, nowMs: () => 0, onStatus: () => {}, onEnclaveChanged: () => {},
  });
  const stream = new LiveStream({
    origin: "wss://node.test", chainId: conn.chain_id, vault: conn.vault, heartbeatMs: HEARTBEAT_MS, answerVersion: options.answerVersion ?? 1, evidence, verifier: () => verifier, trust,
    openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    scheduler, nowMs: () => options.clock?.ms ?? options.clockMs ?? conn.frames[0]?.time ?? 0, monotonicMs: () => scheduler.now, challenge: () => conn.challenge,
    onMessage: (m) => messages.push(m), onUnconfirmed: (withdrawn) => unconfirmed.push(withdrawn), onConfirmedCommand: (m) => confirmed.push(m.offset), onFeed: (f, time) => { feeds.push(f); feedTimes.push(time); }, onProblem: (p) => problems.push(p),
    // Quotes, checkpoints and authorizations are tested through the live client in live-actions.test.ts.
    onQuote: () => {}, onQuoteError: () => {}, onWithdrawal: (w) => confirmed.push(`withdrawal ${w.nonce}`), onCheckpoint: (c) => confirmed.push(c.offset),
    statusFrames: async () => options.status === true, onStatus: (s) => statuses.push(s),
    readNotice: async () => (noticeReads++, options.notice === true ? { notice: null } : Promise.reject(new EngineError(404, "not found"))), onNotice: (n) => notices.push(n),
  });
  return { evidence, stream, trust, sockets, messages, feeds, feedTimes, problems, statuses, notices, noticeReads: () => noticeReads, scheduler, opened, unconfirmed, confirmed };
}

/** Delivers frames `indexes` of `frames`, the vectors' "three frames" by default. */
export const send = (socket: FakeSocket | undefined, ...indexes: number[]) => sendOf(connection.frames, socket, ...indexes);
export const sendOf = (frames: readonly unknown[], socket: FakeSocket | undefined, ...indexes: number[]) => {
  for (const i of indexes) socket?.receive(JSON.stringify(frames[i]));
};

/** A stream started over `setup`, once its first socket has opened. */
export async function started(options?: Parameters<typeof setup>[0]) {
  const t = setup(options);
  t.stream.start();
  await settle();
  return t;
}
