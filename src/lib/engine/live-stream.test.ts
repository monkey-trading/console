/** Tests for the signed stream: ordering, tampering, staleness, resumption and a changed enclave. */

import { describe, expect, it } from "vitest";

import { STALE_AFTER_INTERVALS, UNCONFIRMED } from "./live-stream";
import { connection, HEARTBEAT_MS, OTHER, send, setup, started } from "./live-stream-kit";
import { MOCK_PQ_KEY_ID, settle } from "./test-kit";
import { VECTORS } from "./test-vectors";

describe("a signed stream", () => {
  it("opens with signed=1 and a fresh challenge, delivers each verified command once, and goes live on the first frame", async () => {
    const t = await started();
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`);
    expect(t.opened[0]).toMatchObject({ signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: VECTORS.pq_public_key }, heartbeatMs: HEARTBEAT_MS, pathAndQuery: `/v1/stream?signed=1&challenge=${connection.challenge}` });
    expect(t.feeds).toEqual([]);
    send(t.sockets[0], 0, 1, 2);
    expect(t.messages.map((m) => m.offset)).toEqual(["1205:0", "1206:0"]);
    expect(t.feeds).toEqual(["live"]);
  });

  it("drops the connection at a gap in n, delivering nothing past it", async () => {
    const t = await started();
    send(t.sockets[0], 0, 2);
    expect(t.messages).toEqual([]);
    expect(t.sockets[0]?.closed).toBe(true);
    expect(t.problems[0]).toContain("missed, repeated or received out of order");
    expect(t.feeds.at(-1)).toBe("stale");
  });

  it("drops the connection on a repeated frame", async () => {
    const t = await started();
    send(t.sockets[0], 0, 1, 1);
    expect(t.messages).toHaveLength(1);
    expect(t.sockets[0]?.closed).toBe(true);
  });

  it("drops the connection on a frame whose message was altered, and delivers nothing from it", async () => {
    const t = await started();
    const altered = { ...connection.frames[1], msg: (connection.frames[1]?.msg ?? "").replace("1205", "1999") };
    send(t.sockets[0], 0);
    t.sockets[0]?.receive(JSON.stringify(altered));
    expect(t.messages).toEqual([]);
    expect(t.problems[0]).toBe(UNCONFIRMED);
    expect(t.feeds.at(-1)).toBe("stale");
  });

  it("drops the connection on a frame that is not a signed envelope", async () => {
    const t = await started();
    t.sockets[0]?.receive('{"type":"command"}');
    expect(t.problems[0]).toContain("update that was not signed");
    t.sockets[0]?.receive("");
    expect(t.messages).toEqual([]);
  });

  it("drops the connection when the device clock is far from the frames' signed time", async () => {
    const t = await started({ clockMs: (connection.frames[0]?.time ?? 0) + 31_000 });
    send(t.sockets[0], 0);
    expect(t.problems[0]).toContain("clock");
    expect(t.feeds.at(-1)).toBe("stale");
  });
});

describe("a stream stopped before trust resolves", () => {
  it("opens no socket, however the check ends", async () => {
    const t = setup();
    t.stream.start();
    t.stream.stop();
    await settle();
    expect(t.sockets).toEqual([]);
    expect(t.feeds).toEqual([]);
  });

  it("opens one socket when stopped and started again before trust resolves", async () => {
    const t = setup();
    t.stream.start();
    t.stream.stop();
    t.stream.start();
    await settle();
    expect(t.sockets).toHaveLength(1);
  });
});

describe("the feed going live", () => {
  it("carries the signed time of the frame that made it live, and only that frame", async () => {
    const t = await started();
    send(t.sockets[0], 0, 1);
    expect(t.feeds).toEqual(["live"]);
    expect(t.feedTimes).toEqual([connection.frames[0]?.time]);
  });
});

describe("a stale feed", () => {
  it("goes stale after three heartbeat intervals without a valid frame, and recovers on a fresh connection", async () => {
    const t = await started();
    send(t.sockets[0], 0);
    expect(t.feeds.at(-1)).toBe("live");
    t.scheduler.advance(HEARTBEAT_MS * STALE_AFTER_INTERVALS - 1);
    expect(t.feeds.at(-1)).toBe("live");
    t.scheduler.advance(1);
    expect(t.feeds.at(-1)).toBe("stale");
    expect(t.sockets[0]?.closed).toBe(true);
    t.scheduler.advance(1_000);
    await settle();
    expect(t.sockets).toHaveLength(2);
    send(t.sockets[1], 0);
    expect(t.feeds.at(-1)).toBe("live");
  });

  it("stays stale through every reconnect attempt, and reports one outage once", async () => {
    const t = await started();
    send(t.sockets[0], 0);
    t.sockets[0]?.drop("close");
    // Different reasons in one outage are still one report.
    for (const how of ["error", "close", "error"] as const) {
      t.scheduler.advance(15_000);
      await settle();
      t.sockets.at(-1)?.drop(how);
    }
    expect(t.sockets.length).toBeGreaterThan(3);
    expect(t.feeds).toEqual(["live", "stale"]);
    expect(t.problems).toEqual(["The connection to the server was closed."]);
    t.scheduler.advance(15_000);
    await settle();
    send(t.sockets.at(-1), 0);
    expect(t.feeds).toEqual(["live", "stale", "live"]);
  });

  it("counts a heartbeat as life, so a quiet market is not a stale feed, and goes stale when the heartbeats stop", async () => {
    const t = await started({ accept: true, clockMs: 1 });
    const heartbeat = (n: number) => t.sockets[0]?.receive(JSON.stringify({ v: 1, n, time: 1, msg: '{"type":"heartbeat","head":null}', sig: "0x" }));
    // Heartbeats alone, across more than three intervals, keep the feed live (the verifier here accepts any signature).
    for (let n = 0; n < 6; n++) {
      heartbeat(n);
      t.scheduler.advance(HEARTBEAT_MS * 2);
    }
    expect(t.feeds).toEqual(["live"]);
    expect(t.messages).toEqual([]);
    t.scheduler.advance(HEARTBEAT_MS * STALE_AFTER_INTERVALS);
    expect(t.feeds.at(-1)).toBe("stale");
  });

  it("reopens at the live end when nothing confirmed holds an offset, withdrawing what it showed, with a delay that doubles while it keeps failing", async () => {
    const t = await started();
    // The heartbeat is a chain point and the command after it is not: nothing confirmed holds an offset.
    send(t.sockets[0], 0, 1);
    t.sockets[0]?.drop("close");
    t.scheduler.advance(999);
    await settle();
    expect(t.sockets).toHaveLength(1);
    t.scheduler.advance(1);
    await settle();
    expect([t.sockets[1]?.url, t.unconfirmed.map((w) => w.offsets)]).toEqual([`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`, [["1205:0"]]]);
    t.sockets[1]?.drop("error");
    t.scheduler.advance(1_999);
    await settle();
    expect(t.sockets).toHaveLength(2);
    t.scheduler.advance(1);
    await settle();
    expect(t.sockets).toHaveLength(3);
  });

  it("asks for status frames only when the node serves them, and delivers each status frame", async () => {
    const t = await started({ accept: true, status: true });
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&status=1&challenge=${connection.challenge}`);
    const status = { as_of_ms: 1, takes_orders: true, holds: [], trusted_time: { state: "starting" }, venues: [], unpriced_markets: [] };
    t.sockets[0]?.receive(JSON.stringify({ v: 1, n: 0, time: connection.frames[0]?.time, msg: JSON.stringify({ type: "status", ...status }), sig: "0x00" }));
    expect(t.statuses).toEqual([{ type: "status", ...status }]);
    expect(t.feeds).toEqual(["live"]);
    expect(t.sockets[0]?.closed).toBe(false);
  });

  it("asks for notice frames only when the node serves them, and delivers each, a cleared notice included", async () => {
    const t = await started({ accept: true, notice: true });
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&notice=1&challenge=${connection.challenge}`);
    const frame = (n: number, notice: unknown) => t.sockets[0]?.receive(JSON.stringify({ v: 1, n, time: connection.frames[0]?.time, msg: JSON.stringify({ type: "notice", notice }), sig: "0x00" }));
    frame(0, { text: "Withdrawals are paused.", set_at_ms: 5 });
    frame(1, null);
    expect(t.notices).toEqual([null, { text: "Withdrawals are paused.", set_at_ms: 5 }, null]); // the first is the read before the connection
    expect(t.feeds).toEqual(["live"]);
    frame(2, { text: 7 });
    expect(t.notices).toHaveLength(3);
    expect(t.sockets[0]?.closed).toBe(true);
  });

  it("asks for both kinds of frame together", async () => {
    const t = await started({ accept: true, status: true, notice: true });
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&status=1&notice=1&challenge=${connection.challenge}`);
  });

  it("asks nothing of the node when stopped while it is being verified", async () => {
    const t = setup({ accept: true, notice: true });
    t.stream.start();
    t.stream.stop();
    await settle();
    expect(t.noticeReads()).toBe(0);
    expect(t.sockets).toHaveLength(0);
  });

  it("opens nothing when stopped while a recheck is pending", async () => {
    let address = OTHER;
    const t = await started({ address: () => address });
    address = VECTORS.signer;
    send(t.sockets[0], 0);
    t.stream.stop();
    await settle();
    t.scheduler.advance(60_000);
    await settle();
    expect(t.sockets).toHaveLength(1);
  });

  it("stops for good when stopped, and ignores a late frame from the closed socket", async () => {
    const t = await started();
    t.stream.stop();
    send(t.sockets[0], 0, 1);
    t.scheduler.advance(60_000);
    await settle();
    expect(t.messages).toEqual([]);
    expect(t.sockets).toHaveLength(1);
    expect(t.sockets[0]?.closed).toBe(true);
  });
});

describe("a changed enclave", () => {
  it("rejects frames signed under an address other than the attested one", async () => {
    const t = await started({ address: () => OTHER });
    send(t.sockets[0], 0);
    expect(t.messages).toEqual([]);
    expect(t.problems[0]).toBe(UNCONFIRMED);
  });

  it("verifies the node again after a failed frame and carries on under the new address", async () => {
    let address = OTHER;
    const t = await started({ address: () => address });
    address = VECTORS.signer;
    send(t.sockets[0], 0);
    await settle();
    t.scheduler.advance(1_000);
    await settle();
    send(t.sockets[1], 0, 1);
    expect(t.messages.map((m) => m.offset)).toEqual(["1205:0"]);
    expect(t.feeds.at(-1)).toBe("live");
  });
});
