/** Tests for the signed stream a deployment opens for version 2 frames, through the real verifier and the engine's version 2 vector connections. */

import { describe, expect, it } from "vitest";

import { connection, connectionV2, OTHER, send, sendOf, started } from "./live-stream-kit";
import { MOCK_PQ_KEY_ID } from "./test-kit";
import { enclaveFrames } from "./test-frames";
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
      source: { kind: "frame", pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}`, n: 0 },
      signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID }, history: { head: { epoch: "1", turn: "0", position: 0 } },
    });
    expect(held[1]?.history).toMatchObject({ head: { seq: "1206", prefix: connectionV2.history?.prefix }, inner: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    expect(held.every((e) => e.signatures.ecdsa !== null && e.signatures.pq !== null)).toBe(true);
  });

  it("holds the frame that a bare chain point covers with the point's ML-DSA signature, and none for a point the verifier refuses", async () => {
    const signer = enclaveFrames({ chainId: connectionV2.chain_id, vault: connectionV2.vault });
    const time = connectionV2.frames[0]?.time ?? 0;
    const head = { epoch: 3, turn: 9, position: 2, seq: 77, prefix: `0x${"ab".repeat(32)}` } as const;
    const path = connectionV2.path_and_query; // the verifier checks the vector's path, which the kit gives it in place of the client's
    const first = await signer.frame({ challenge: connectionV2.challenge, pathAndQuery: path, n: 0, time, msg: '{"type":"heartbeat","head":null}', head, previous: null });
    const second = await signer.frame({ challenge: connectionV2.challenge, pathAndQuery: path, n: 1, time, msg: '{"type":"heartbeat","head":null}', head: { ...head, seq: 78 }, previous: first.digest });
    const t = await started({ answerVersion: 2, connection: connectionV2 });
    t.sockets[0]?.receive(first.text);
    t.sockets[0]?.receive(second.text);
    expect(t.evidence.all().map((e) => e.signatures.pq)).toEqual([null, null]);
    // The point signs the digest of the last frame only, so only the second history gets its signature.
    const point = signer.point(1, second.digest);
    t.sockets[0]?.receive(point);
    expect(t.evidence.all().map((e) => [e.history.head.seq, e.signatures.pq])).toEqual([["77", null], ["78", (JSON.parse(point) as { pq: string }).pq]]);
    const refused = await started({ answerVersion: 2, connection: connectionV2 });
    refused.sockets[0]?.receive(first.text);
    refused.sockets[0]?.receive(JSON.stringify({ type: "point", n: 0, pq: "AAAA" }));
    expect(refused.evidence.all().map((e) => e.signatures.pq)).toEqual([null]);
  });

  it("holds what a frame and a bare chain point of a rejected signer identify, shows nothing of them, and holds nothing that does not verify", async () => {
    const signer = enclaveFrames({ chainId: connectionV2.chain_id, vault: connectionV2.vault });
    const time = connectionV2.frames[0]?.time ?? 0;
    const head = { epoch: 3, turn: 9, position: 2, seq: 77, prefix: `0x${"ab".repeat(32)}` } as const;
    const path = connectionV2.path_and_query;
    const msg = (offset: string) => JSON.stringify({ offset, type: "command", seq: Number(offset.split(":")[0]), ts: time, cmd: { type: "tick" }, events: [] });
    const first = await signer.frame({ challenge: connectionV2.challenge, pathAndQuery: path, n: 0, time, msg: msg("1205:0"), head, previous: null });
    const second = await signer.frame({ challenge: connectionV2.challenge, pathAndQuery: path, n: 1, time, msg: msg("1206:0"), head: { ...head, seq: 78 }, previous: first.digest });
    // It carries an ML-DSA half, which a console that held it without verifying would attach to the history it names.
    const forged = JSON.stringify({ ...(JSON.parse(second.text) as object), head: { ...head, seq: 79 }, pq: "AAAA" });
    const arrivals = {
      point: [signer.point(0, first.digest), [["77", true]]],
      frame: [second.text, [["77", false], ["78", false]]],
      "forged point": [JSON.stringify({ type: "point", n: 0, pq: "AAAA" }), [["77", false]]],
      "forged frame": [forged, [["77", false]]],
    } as const;
    for (const [name, [text, held]] of Object.entries(arrivals)) {
      const t = await started({ answerVersion: 2, connection: connectionV2 });
      t.sockets[0]?.receive(first.text);
      expect(t.messages.map((m) => m.offset)).toEqual(["1205:0"]);
      t.trust.heedSigner({ epoch: 2, address: OTHER });
      t.sockets[0]?.receive(text);
      expect(t.sockets[0]?.closed, name).toBe(true);
      expect(t.messages.map((m) => m.offset), name).toEqual(["1205:0"]);
      expect(t.confirmed, name).toEqual([]);
      expect(t.evidence.all().map((e) => [e.history.head.seq, e.signatures.pq !== null]), name).toEqual(held);
      for (const entry of t.evidence.all()) expect(entry, name).toMatchObject({ source: { kind: "frame", pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}` }, signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID } });
    }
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
