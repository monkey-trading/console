/** Tests for the signed stream's chain points: confirmation, the deadline, bare points, the close frame and resuming after what was confirmed. */

import { describe, expect, it } from "vitest";

import { RESUME_WINDOW_MS } from "./live-frames";
import { UNCONFIRMED } from "./live-stream";
import { connection, HEARTBEAT_MS, OTHER, sendOf, started } from "./live-stream-kit";
import { acceptAll, MOCK_PQ_KEY, MOCK_PQ_KEY_ID, pairOf, scriptedFrames, settle } from "./test-kit";
import { vectorConnection } from "./test-vectors";
import type { Verifier } from "./verifier";

const vector = (name: string) => vectorConnection(name).frames;
/** The scripted checker in place of the real one: any signature verifies, and `pq` marks a chain point. */
const scripted: Verifier = { ...acceptAll, openFrames: (c) => scriptedFrames(c.heartbeatMs + 2_000) };
const time = connection.frames[0]?.time ?? 0;
const frame = (n: number, msg: object, point = false) => JSON.stringify({ v: 2, n, time, msg: JSON.stringify(msg), sig: "0x00", ...(point ? { pq: "p" } : {}) });
const command = (seq: number, cmd: object = { type: "tick" }) => ({ offset: `${seq}:0`, type: "command", seq, ts: time, cmd, events: [] });

/** Reconnects after the backoff's first second. */
async function reconnect(t: Awaited<ReturnType<typeof started>>) {
  t.scheduler.advance(1_000);
  await settle();
}

describe("chain points under the attested key", () => {
  it("confirms each frame a chain point covers, through the newest log message", async () => {
    const t = await started();
    sendOf(vector("three frames"), t.sockets[0], 0, 1);
    expect(t.stream.confirmedOffset()).toBeNull();
    sendOf(vector("three frames"), t.sockets[0], 2);
    expect([t.stream.confirmedOffset(), t.messages.map((m) => m.offset), t.problems]).toEqual(["1206:0", ["1205:0", "1206:0"], []]);
  });

  it("shows a frame before its point, and closes the connection when no point confirms it within the heartbeat interval and 2 s", async () => {
    const t = await started();
    sendOf(vector("an unconfirmed tail"), t.sockets[0], 0, 1);
    expect(t.messages.map((m) => m.offset)).toEqual(["1205:0"]);
    t.scheduler.advance(HEARTBEAT_MS + 2_000);
    expect(t.sockets[0]?.closed).toBe(false);
    t.scheduler.advance(1);
    expect(t.problems).toEqual([UNCONFIRMED]);
    expect([t.sockets[0]?.closed, t.feeds.at(-1)]).toEqual([true, "stale"]);
  });

  it("takes a bare chain point, sent as trusted time halts, as confirming the tail", async () => {
    const t = await started();
    const tail = vectorConnection("a bare point confirms the tail");
    sendOf(tail.frames, t.sockets[0], 0, 1);
    t.sockets[0]?.receive(JSON.stringify(tail.point));
    t.scheduler.advance(HEARTBEAT_MS * 2);
    expect([t.stream.confirmedOffset(), t.problems, t.sockets[0]?.closed]).toEqual(["1205:0", [], false]);
  });

  it("closes the connection at once on an altered point or one by another key, delivering nothing from that frame", async () => {
    // The altered point is the opening heartbeat's; the other key's, the third frame's.
    for (const [name, shown] of [["an altered point", []], ["a point by another key", ["1205:0"]]] as const) {
      const t = await started();
      sendOf(vector(name), t.sockets[0], 0, 1, 2);
      expect([t.messages.map((m) => m.offset), t.sockets[0]?.closed], name).toEqual([shown, true]);
      expect(t.problems, name).toEqual([UNCONFIRMED]);
    }
  });

  it("refuses a version-1 frame, which carries no chain points, from a node whose attestation names an ML-DSA key", async () => {
    const t = await started();
    sendOf(vector("a version-1 frame"), t.sockets[0], 0);
    expect([t.feeds, t.problems]).toEqual([["stale"], [UNCONFIRMED]]);
  });
});

describe("what only a confirmed message may change", () => {
  const checkpoint = { offset: "1206:1", type: "checkpoint", seq: 1206, root: `0x${"00".repeat(32)}` };
  const withdrawal = { offset: "1206:2", type: "withdrawal", account: `0x${"aa".repeat(20)}`, amount: "10", nonce: 3, chain_id: 31337, vault: `0x${"00".repeat(20)}`, signature: "0x22" };

  it("takes a command, a checkpoint and an authorization only once a chain point confirms them, showing the command at once", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1206)));
    t.sockets[0]?.receive(frame(1, checkpoint));
    t.sockets[0]?.receive(frame(2, withdrawal));
    expect([t.messages.map((m) => m.offset), t.confirmed]).toEqual([["1206:0"], []]);
    t.sockets[0]?.receive('{"type":"point","n":2,"pq":"p"}');
    expect(t.confirmed).toEqual(["1206:0", "1206:1", "withdrawal 3"]);
  });

  it("takes nothing more from the moment another signer is named, by a frame's point or a bare one, until the node attests that signer", async () => {
    const FIRST = "0x0000000000000000000000000000000000000001"; // the scripted verifier's enclave
    for (const point of [frame(1, command(1207), true), '{"type":"point","n":1,"pq":"p"}']) {
      let attested = FIRST;
      const t = await started({ verifier: { ...scripted, verifyMockAttestation: () => ({ ok: true, enclave: { address: attested, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: MOCK_PQ_KEY, release: null, config: null } }) } });
      t.sockets[0]?.receive(frame(0, command(1206)));
      t.trust.heedSigner({ epoch: 2, address: OTHER });
      t.sockets[0]?.receive(point);
      expect([t.messages.map((m) => m.offset), t.confirmed, t.sockets[0]?.closed], point).toEqual([["1206:0"], [], true]);
      expect(t.problems, point).toEqual([t.trust.whyRefused(pairOf(FIRST))]);
      // No connection opens while the node attests the key put aside; the one to the signer named resumes from nothing confirmed, so what the other showed is withdrawn.
      await reconnect(t);
      expect(t.sockets, point).toHaveLength(1);
      attested = OTHER;
      t.scheduler.advance(2_000);
      await settle();
      expect([t.sockets.length, t.unconfirmed, t.confirmed], point).toEqual([2, [{ offsets: ["1206:0"], fromMs: time }], []]);
    }
  });

  it("never takes them from a connection that ends before a chain point confirms them", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, checkpoint));
    t.sockets[0]?.receive(frame(1, withdrawal));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    expect(t.confirmed).toEqual([]);
  });
});

describe("a connection that ends", () => {
  it("is resumed after the newest confirmed log message", async () => {
    const t = await started();
    sendOf(vector("three frames"), t.sockets[0], 0, 1, 2);
    t.sockets[0]?.drop("close");
    await reconnect(t);
    expect(t.sockets[1]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1206:0&challenge=${connection.challenge}`);
  });

  it("takes what the next connection sends again in place of what it showed, showing each message once", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    expect(t.sockets[1]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1204:0&challenge=${connection.challenge}`);
    t.sockets[1]?.receive(frame(0, command(1205)));
    t.sockets[1]?.receive(frame(1, command(1206), true));
    expect([t.messages.map((m) => m.offset), t.stream.confirmedOffset(), t.unconfirmed]).toEqual([["1204:0", "1205:0", "1206:0"], "1206:0", []]);
  });

  it("withdraws what it showed when the next connection sends it otherwise, and takes the server's on the connection after, ending the loop", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    t.sockets[1]?.receive(frame(0, { type: "heartbeat", head: "1205:0" }, true));
    t.sockets[1]?.receive(frame(1, command(1205, { type: "tock" })));
    expect([t.problems, t.unconfirmed.map((w) => w.offsets), t.sockets[1]?.closed]).toEqual([["The connection to the server was closed.", UNCONFIRMED], [["1205:0"]], true]);
    await settle(); // the attestation is checked again before the stream reopens
    await reconnect(t);
    expect(t.sockets[2]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1204:0&challenge=${connection.challenge}`);
    t.sockets[2]?.receive(frame(0, command(1205, { type: "tock" }), true));
    expect([t.messages.map((m) => m.cmd.type), t.sockets[2]?.closed, t.stream.confirmedOffset()]).toEqual([["tick", "tick", "tock"], false, "1205:0"]);
  });

  it("steps past the PQ-covered log's entries, delivering none, confirming them with the commands and resuming after them", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1205)));
    t.sockets[0]?.receive(frame(1, { offset: "1205:1", type: "pq", seq: 1205, signature: "AAAA" }));
    t.sockets[0]?.receive(frame(2, { offset: "1205:2", type: "mac", tag: "ab" }, true));
    expect([t.messages.map((m) => m.offset), t.stream.confirmedOffset(), t.problems, t.feeds.at(-1)]).toEqual([["1205:0"], "1205:2", [], "live"]);
    t.sockets[0]?.receive(frame(3, { offset: "1205:3", type: "signer", pq_public_key: MOCK_PQ_KEY }));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    expect(t.sockets[1]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1205:2&challenge=${connection.challenge}`);
    // The entry shown and not confirmed is sent again unchanged, and taken as the same entry.
    t.sockets[1]?.receive(frame(0, { offset: "1205:3", type: "signer", pq_public_key: MOCK_PQ_KEY }));
    t.sockets[1]?.receive(frame(1, command(1206), true));
    expect([t.messages.map((m) => m.offset), t.stream.confirmedOffset(), t.problems]).toEqual([["1205:0", "1206:0"], "1206:0", ["The connection to the server was closed."]]);
  });

  it("resumes after the last message taken when the differing message is itself a chain point, and shows the server's", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    t.sockets[1]?.receive(frame(0, { type: "heartbeat", head: "1205:0" }, true));
    t.sockets[1]?.receive(frame(1, command(1205, { type: "tock" }), true));
    expect([t.unconfirmed.map((w) => w.offsets), t.sockets[1]?.closed]).toEqual([[["1205:0"]], true]);
    await settle();
    await reconnect(t);
    expect(t.sockets[2]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1204:0&challenge=${connection.challenge}`);
    t.sockets[2]?.receive(frame(0, command(1205, { type: "tock" }), true));
    expect(t.messages.map((m) => m.cmd.type)).toEqual(["tick", "tick", "tock"]);
  });

  it("withdraws a command from the time it was shown at, its frame's, when its own is later", async () => {
    const clock = { ms: time };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, { ...command(1205), ts: 4_102_444_800_000 }));
    t.sockets[0]?.drop("close");
    clock.ms += RESUME_WINDOW_MS + 1;
    await reconnect(t);
    expect(t.unconfirmed).toEqual([{ offsets: ["1205:0"], fromMs: time }]);
  });

  it("does not count a differing frame as one taken, so a resume past the window from the last one taken starts at the live end", async () => {
    const clock = { ms: time };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    clock.ms += RESUME_WINDOW_MS + 1;
    // Signed at the device's time, so only its message differs from what was shown.
    t.sockets[1]?.receive(JSON.stringify({ v: 2, n: 0, time: clock.ms, msg: JSON.stringify(command(1205, { type: "tock" })), sig: "0x00" }));
    expect([t.sockets[1]?.closed, t.unconfirmed.map((w) => w.offsets)]).toEqual([true, [["1205:0"]]]);
    await settle();
    t.scheduler.advance(2_000); // the backoff has doubled
    await settle();
    expect(t.sockets[2]?.url).toBe(`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`);
  });

  it("refuses a message out of order, withdrawing the one ahead of it that no point confirmed, and resumes after what was", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(999_999)));
    t.sockets[0]?.receive(frame(2, command(1205)));
    expect([t.problems, t.unconfirmed.map((w) => w.offsets), t.sockets[0]?.closed]).toEqual([[UNCONFIRMED], [["999999:0"]], true]);
    await settle();
    await reconnect(t);
    expect(t.sockets[1]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1204:0&challenge=${connection.challenge}`);
  });

  it("withdraws a shown message that the next connection's head shows the server never logged", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1300)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    t.sockets[1]?.receive(frame(0, { type: "heartbeat", head: "1204:0" }, true));
    expect([t.unconfirmed.map((w) => w.offsets), t.sockets[1]?.closed]).toEqual([[["1300:0"]], true]);
  });

  it("bounds a command's time by its frame's, and names the last confirmed frame's time as the feed goes stale", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(JSON.stringify({ v: 2, n: 0, time, msg: JSON.stringify({ type: "heartbeat", head: null }), sig: "0x00", pq: "p" }));
    t.sockets[0]?.receive(JSON.stringify({ v: 2, n: 1, time: time + 500, msg: JSON.stringify({ ...command(1205), ts: 4_102_444_800_000 }), sig: "0x00" }));
    expect(t.messages.map((m) => m.ts)).toEqual([time + 500]);
    t.sockets[0]?.drop("close");
    expect(t.feeds).toEqual(["live", "stale"]);
    expect(t.feedTimes.at(-1)).toBe(time);
  });

  it("names what it showed and no chain point has confirmed, on the open connection and once it ends", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1205), true));
    t.sockets[0]?.receive(frame(1, command(1206)));
    expect(t.stream.unconfirmed()).toEqual({ offsets: ["1206:0"], fromMs: time });
    t.sockets[0]?.drop("close");
    expect(t.stream.unconfirmed()).toEqual({ offsets: ["1206:0"], fromMs: time });
  });

  it("names the device's time as the feed goes stale when no chain point has confirmed a frame, never a frame's own", async () => {
    const clock = { ms: time - 20_000 };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1205)));
    t.sockets[0]?.drop("close");
    expect([t.feeds, t.feedTimes.at(-1)]).toEqual([["live", "stale"], time - 20_000]);
  });

  it("is resumed at the live end after the window, withdrawing what no chain point confirmed", async () => {
    const clock = { ms: time };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    clock.ms += RESUME_WINDOW_MS + 1;
    await reconnect(t);
    expect([t.sockets[1]?.url, t.unconfirmed]).toEqual([`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`, [{ offsets: ["1205:0"], fromMs: time }]]);
  });

  it("by the server's close frame, a chain point, is resumed after what it confirmed", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1205)));
    t.sockets[0]?.receive(frame(1, { type: "close", reason: "the server is stopping" }, true));
    expect([t.sockets[0]?.closed, t.problems, t.stream.confirmedOffset()]).toEqual([true, ["The connection to the server was closed."], "1205:0"]);
    await reconnect(t);
    expect(t.sockets[1]?.url).toBe(`wss://node.test/v1/stream?signed=1&after=1205:0&challenge=${connection.challenge}`);
  });

  it("starts again at the live end once the stream is stopped and started", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, command(1205), true));
    t.stream.stop();
    t.stream.start();
    await settle();
    expect([t.sockets[1]?.url, t.stream.confirmedOffset()]).toEqual([`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`, null]);
  });
});
