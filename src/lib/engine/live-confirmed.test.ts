/** Tests that the live client hands a command to what may act on it only once a chain point has confirmed it, and never after a failure. */

import { describe, expect, it } from "vitest";

import { subscribeConfirmed } from "./client";
import { LiveEngineClient } from "./live";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, scriptedFrames, settle } from "./test-kit";
import { VECTORS } from "./test-vectors";
import type { StreamMessage } from "./types";
import type { Verifier } from "./verifier";

const TIME = 1_000;
/** Any signature verifies, and `pq` marks a chain point. */
const scripted: Verifier = { ...acceptAll, openFrames: (c) => scriptedFrames(c.heartbeatMs + 2_000) };
const revoked = (seq: number) => ({
  offset: `${seq}:0`, type: "command", seq, ts: TIME, cmd: { type: "revoke_session_key" },
  events: [{ type: "session_key_revoked", account: `0x${"aa".repeat(20)}`, session_key: `0x${"bb".repeat(20)}` }],
});
const frame = (n: number, msg: object, point = false) => JSON.stringify({ v: 2, n, time: TIME, msg: JSON.stringify(msg), sig: "0x00", ...(point ? { pq: "p" } : {}) });

/** A live client over a fake node and socket, with both kinds of subscriber. */
async function following() {
  const sockets: FakeSocket[] = [];
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const scheduler = new FakeScheduler();
  const client = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: `0x${"00".repeat(20)}`, heartbeatMs: 5_000,
    loadVerifier: async () => scripted, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    scheduler, monotonicMs: () => scheduler.now, nowMs: () => TIME, challenge: () => "ab".repeat(32),
  });
  const shown: StreamMessage[] = [];
  const confirmed: StreamMessage[] = [];
  const stops = [client.subscribe((m) => shown.push(m)), subscribeConfirmed(client, (m) => confirmed.push(m))];
  await settle();
  return { sockets, shown, confirmed, stop: () => { for (const stop of stops) stop(); } };
}

describe("a confirmed subscriber", () => {
  it("takes a revocation the stream shows only once a chain point confirms it", async () => {
    const t = await following();
    t.sockets[0]?.receive(frame(0, revoked(7)));
    expect([t.shown.map((m) => m.seq), t.confirmed]).toEqual([[7], []]);
    t.sockets[0]?.receive('{"type":"point","n":0,"pq":"p"}');
    expect(t.confirmed.map((m) => m.seq)).toEqual([7]);
    t.stop();
  });

  it("never takes one from a connection that ends before a chain point", async () => {
    const t = await following();
    t.sockets[0]?.receive(frame(0, revoked(7)));
    t.sockets[0]?.drop("close");
    expect([t.shown.map((m) => m.seq), t.confirmed]).toEqual([[7], []]);
    t.stop();
  });
});
