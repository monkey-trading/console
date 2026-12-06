/** Tests for the signed stream's chain points: confirmation, the deadline, bare points, the close frame and resuming after what was confirmed. */

import { describe, expect, it } from "vitest";

import { RESUME_WINDOW_MS } from "./live-frames";
import { connection, HEARTBEAT_MS, sendOf, started } from "./live-stream-kit";
import { acceptAll, scriptedFrames, settle } from "./test-kit";
import { vectorConnection } from "./test-vectors";
import type { Verifier } from "./verifier";

const vector = (name: string) => vectorConnection(name).frames;
/** The scripted checker in place of the real one: any signature verifies, and `pq` marks a chain point. */
const scripted: Verifier = { ...acceptAll, openFrames: (c) => scriptedFrames(c.heartbeatMs + 2_000) };
const time = connection.frames[0]?.time ?? 0;
const frame = (n: number, msg: object, point = false) => JSON.stringify({ v: 2, n, time, msg: JSON.stringify(msg), sig: "0x00", ...(point ? { pq: "p" } : {}) });
const command = (seq: number, cmd: object = { type: "tick" }) => ({ offset: `${seq}:0`, type: "command", seq, ts: time, cmd, events: [] });
const HEARTBEAT = { type: "heartbeat", head: null };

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
    expect(t.problems).toEqual([`An update from the server failed verification: no ML-DSA signature confirmed frame 1 within ${HEARTBEAT_MS + 2_000} ms.`]);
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
      expect(t.problems, name).toEqual(["An update from the server failed verification: the ML-DSA signature is not the attested key's over these bytes."]);
    }
  });

  it("refuses a version-1 frame, which carries no chain points, from a node whose attestation names an ML-DSA key", async () => {
    const t = await started();
    sendOf(vector("a version-1 frame"), t.sockets[0], 0);
    expect([t.feeds, t.problems]).toEqual([["stale"], ["An update from the server failed verification: frame version 1 is not 2."]]);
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
    const t = await started();
    sendOf(vector("an unconfirmed tail"), t.sockets[0], 0, 1);
    t.sockets[0]?.drop("close");
    await reconnect(t);
    sendOf(vector("three frames"), t.sockets[1], 0, 1, 2);
    expect([t.messages.map((m) => m.offset), t.stream.confirmedOffset(), t.unconfirmed]).toEqual([["1205:0", "1206:0"], "1206:0", []]);
  });

  it("fails the next connection when it sends a shown message otherwise, and keeps comparing on the one after", async () => {
    const t = await started({ verifier: scripted });
    t.sockets[0]?.receive(frame(0, HEARTBEAT, true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    await reconnect(t);
    t.sockets[1]?.receive(frame(0, HEARTBEAT, true));
    t.sockets[1]?.receive(frame(1, command(1205, { type: "tock" })));
    expect(t.problems).toEqual(["The connection to the server was closed.", "An update from the server differs from the one shown before the connection was interrupted."]);
    expect([t.messages.map((m) => m.cmd.type), t.sockets[1]?.closed]).toEqual([["tick"], true]);
    await settle(); // the attestation is checked again before the stream reopens
    await reconnect(t);
    expect(t.sockets[2]?.url).toBe(`wss://node.test/v1/stream?signed=1&from=1205&challenge=${connection.challenge}`);
  });

  it("is resumed at the live end after the window, withdrawing what no chain point confirmed", async () => {
    const clock = { ms: time };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205)));
    t.sockets[0]?.drop("close");
    clock.ms += RESUME_WINDOW_MS + 1;
    await reconnect(t);
    expect([t.sockets[1]?.url, t.unconfirmed]).toEqual([`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`, [["1205:0"]]]);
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
