/** Tests for the signed stream a deployment opens for version 2 frames, through the real verifier and the engine's version 2 vector connections. */

import { describe, expect, it } from "vitest";

import { connection, connectionV2, send, sendOf, started } from "./live-stream-kit";
import { MOCK_PQ_KEY_ID } from "./test-kit";
import { VECTORS } from "./test-vectors";

describe("a version 2 stream", () => {
  it("opens with version=2 beside signed=1, and tells the verifier to take only version 2 frames", async () => {
    const t = await started({ answerVersion: 2, connection: connectionV2 });
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}`);
    expect(t.opened[0]).toMatchObject({ version: 2, pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}` });
  });

  it("verifies the frames, goes live, and holds each history they name with the frame as received and its signatures", async () => {
    const t = await started({ answerVersion: 2, connection: connectionV2 });
    sendOf(connectionV2.frames, t.sockets[0], 0, 1, 2);
    expect(t.feeds).toEqual(["live"]);
    expect(t.problems).toEqual([]);
    // The first two frames name one history, held once; the third names the history the vector ends on.
    const held = t.evidence.all();
    expect(held.map((e) => e.history.head.seq)).toEqual(["1204", "1206"]);
    expect(held[0]).toMatchObject({
      source: { kind: "frame", pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}`, n: 0, text: JSON.stringify(connectionV2.frames[0]) },
      signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID }, history: { head: { epoch: "1", turn: "0", position: 0 } },
    });
    expect(held[1]?.history).toMatchObject({ head: { seq: "1206", prefix: connectionV2.history?.prefix }, inner: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    expect(held.every((e) => e.signatures.ecdsa !== null && e.signatures.pq !== null)).toBe(true);
  });

  it("holds a bare chain point as received once the verifier accepts it, and none it refuses", async () => {
    // A verifier that accepts every signature takes the point; the real one refuses a point it did not sign, and nothing is held.
    const accepted = await started({ answerVersion: 2, connection: connectionV2, accept: true });
    const point = JSON.stringify({ type: "point", n: 1, pq: "AAAA" });
    accepted.sockets[0]?.receive(point);
    expect(accepted.evidence.chainPoints()).toEqual([{ pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}`, text: point }]);
    const refused = await started({ answerVersion: 2, connection: connectionV2 });
    refused.sockets[0]?.receive(point);
    expect(refused.evidence.chainPoints()).toEqual([]);
  });

  it("closes the connection on a version 1 frame, which a relay could have put in its place", async () => {
    const t = await started({ answerVersion: 2, connection: connectionV2 });
    send(t.sockets[0], 0);
    expect(t.messages).toEqual([]);
    expect(t.sockets[0]?.closed).toBe(true);
    expect(t.feeds.at(-1)).toBe("stale");
    expect(t.evidence.all()).toEqual([]);
  });

  it("closes the connection on a version 2 frame whose head was removed or altered", async () => {
    const removed = await started({ answerVersion: 2, connection: connectionV2 });
    const bare: Record<string, unknown> = { ...connectionV2.frames[0] };
    delete bare.head;
    removed.sockets[0]?.receive(JSON.stringify(bare));
    expect(removed.sockets[0]?.closed).toBe(true);
    const altered = await started({ answerVersion: 2, connection: connectionV2 });
    altered.sockets[0]?.receive(JSON.stringify({ ...connectionV2.frames[0], head: { ...(connectionV2.frames[0] as unknown as { head: object }).head, seq: 1 } }));
    expect(altered.sockets[0]?.closed).toBe(true);
    expect(altered.evidence.all()).toEqual([]);
  });
});

describe("a stream of a deployment that does not mark the server", () => {
  it("opens without version=2 and holds no history", async () => {
    const t = await started();
    expect(t.sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&challenge=${connection.challenge}`);
    send(t.sockets[0], 0, 1);
    expect(t.evidence.all()).toEqual([]);
  });
});
