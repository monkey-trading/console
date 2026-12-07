/** Tests for a connection that reopens at the live end: it keeps the newest confirmed offset as a floor. */

import { describe, expect, it } from "vitest";

import { RESUME_WINDOW_MS } from "./live-frames";
import { connection, started } from "./live-stream-kit";
import { acceptAll, scriptedFrames, settle } from "./test-kit";
import type { Verifier } from "./verifier";

const scripted: Verifier = { ...acceptAll, openFrames: (c) => scriptedFrames(c.heartbeatMs + 2_000) };
const time = connection.frames[0]?.time ?? 0;
const frame = (n: number, msg: object, point = false) => JSON.stringify({ v: 2, n, time, msg: JSON.stringify(msg), sig: "0x00", ...(point ? { pq: "p" } : {}) });
const command = (seq: number) => ({ offset: `${seq}:0`, type: "command", seq, ts: time, cmd: { type: "tick" }, events: [] });

async function reconnect(t: Awaited<ReturnType<typeof started>>) {
  t.scheduler.advance(1_000);
  await settle();
}

describe("a connection at the live end", () => {
  it("refuses, at the live end, a frame whose offset a chain point confirmed, so no withdrawal takes that message away", async () => {
    const clock = { ms: time };
    const t = await started({ verifier: scripted, clock });
    t.sockets[0]?.receive(frame(0, command(1204), true));
    t.sockets[0]?.receive(frame(1, command(1205), true));
    t.sockets[0]?.receive(frame(2, command(1206)));
    t.sockets[0]?.drop("close");
    clock.ms += RESUME_WINDOW_MS + 1;
    await reconnect(t);
    expect([t.sockets[1]?.url, t.unconfirmed, t.stream.confirmedOffset()]).toEqual([`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`, [{ offsets: ["1206:0"], fromMs: time }], "1205:0"]);
    // A forged frame names a confirmed message's offset and no point follows.
    const forged = (n: number, seq: number) => JSON.stringify({ v: 2, n, time: clock.ms, msg: JSON.stringify(command(seq)), sig: "0x00" });
    t.sockets[1]?.receive(forged(0, 1204));
    expect([t.sockets[1]?.closed, t.messages.map((m) => m.offset)]).toEqual([true, ["1204:0", "1205:0", "1206:0"]]);
    await settle();
    expect(t.unconfirmed).toEqual([{ offsets: ["1206:0"], fromMs: time }]);
    // The floor outlasts the refused connection: the next live-end one refuses the other confirmed offset too.
    t.scheduler.advance(2_000);
    await settle();
    t.sockets[2]?.receive(forged(0, 1205));
    expect([t.sockets[2]?.closed, t.unconfirmed, t.stream.confirmedOffset()]).toEqual([true, [{ offsets: ["1206:0"], fromMs: time }], "1205:0"]);
    // A message after the floor is taken.
    await settle();
    t.scheduler.advance(4_000);
    await settle();
    t.sockets[3]?.receive(forged(0, 1207));
    expect([t.sockets[3]?.closed, t.messages.map((m) => m.offset).at(-1)]).toEqual([false, "1207:0"]);
  });
});
