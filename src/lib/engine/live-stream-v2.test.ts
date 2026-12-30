/** Tests for the signed stream a deployment opens for version 2 frames, through the real verifier and the engine's version 2 vector connections. */

import { describe, expect, it } from "vitest";

import { connection, connectionV2, HEARTBEAT_MS, OTHER, send, sendOf, started } from "./live-stream-kit";
import type { Hex } from "viem";
import { MOCK_PQ_KEY_ID, pairOf } from "./test-kit";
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

  describe("once the vault rejects the signer", () => {
    const signer = enclaveFrames({ chainId: connectionV2.chain_id, vault: connectionV2.vault });
    const time = connectionV2.frames[0]?.time ?? 0;
    const head = { epoch: 3, turn: 9, position: 2, seq: 77, prefix: `0x${"ab".repeat(32)}` } as const;
    const path = connectionV2.path_and_query;
    const command = (offset: string) => JSON.stringify({ offset, type: "command", seq: Number(offset.split(":")[0]), ts: time, cmd: { type: "tick" }, events: [] });
    const beat = '{"type":"heartbeat","head":null}';
    const frame = (n: number, msg: string, previous: Hex | null, seq = 77 + n, chainPoint = false) => signer.frame({ challenge: connectionV2.challenge, pathAndQuery: path, n, time, msg, head: { ...head, seq }, previous, chainPoint });

    /** A stream that showed its first frame, a command, and then had its signer rejected; `then` runs against it. */
    async function rejected(reported = true) {
      const first = await frame(0, command("1205:0"), null, 77);
      const t = await started({ answerVersion: 2, connection: connectionV2 });
      t.sockets[0]?.receive(first.text);
      t.trust.heedSigner({ epoch: 2, address: OTHER });
      // The page hears the verdict that ends the signer, which the kit's trust does not report by itself.
      if (reported) t.stream.distrust(t.trust.whyRefused(pairOf(VECTORS.signer)));
      return { t, first, socket: t.sockets[0] };
    }
    const held = (t: Awaited<ReturnType<typeof started>>) => t.evidence.all().map((e) => [e.history.head.seq, e.signatures.pq !== null]);

    it("keeps the connection open and the feed stale, shows nothing, and closes after one heartbeat interval", async () => {
      const { t, socket } = await rejected();
      expect(t.feeds.at(-1)).toBe("stale");
      expect(socket?.closed).toBe(false);
      t.scheduler.advance(HEARTBEAT_MS - 1);
      expect(socket?.closed).toBe(false);
      t.scheduler.advance(1);
      expect(socket?.closed).toBe(true);
      expect(t.messages.map((m) => m.offset)).toEqual(["1205:0"]);
    });

    it("starts the same wind-down at its next message when no verdict was reported", async () => {
      const { t, first, socket } = await rejected(false);
      const second = await frame(1, beat, first.digest, 78);
      socket?.receive(second.text);
      expect(socket?.closed).toBe(false);
      t.scheduler.advance(HEARTBEAT_MS);
      expect(socket?.closed).toBe(true);
    });

    it("holds the point that covers the last frame, with its signature, and closes", async () => {
      const { t, first, socket } = await rejected();
      socket?.receive(signer.point(0, first.digest));
      expect(socket?.closed).toBe(true);
      expect(held(t)).toEqual([["77", true]]);
      expect(t.confirmed).toEqual([]);
    });

    it("reads a heartbeat between chain points, then holds the bare point that covers it and the history it identifies", async () => {
      const { t, first, socket } = await rejected();
      const second = await frame(1, beat, first.digest, 78);
      socket?.receive(second.text);
      expect(socket?.closed).toBe(false);
      expect(held(t)).toEqual([["77", false], ["78", false]]);
      socket?.receive(signer.point(1, second.digest));
      expect(socket?.closed).toBe(true);
      expect(held(t)).toEqual([["77", false], ["78", true]]);
    });

    it("holds a frame that is a chain point and closes", async () => {
      const { t, first, socket } = await rejected();
      socket?.receive((await frame(1, beat, first.digest, 78, true)).text);
      expect(socket?.closed).toBe(true);
      expect(held(t)).toEqual([["77", false], ["78", true]]);
    });

    it.each([["a command", [["77", false], ["78", false]]], ["a point that does not verify", [["77", false]]], ["a frame that does not verify", [["77", false]]]] as const)("closes at once on %s and holds only what verified", async (what, expected) => {
      const { t, first, socket } = await rejected();
      const next = await frame(1, command("1206:0"), first.digest, 78);
      const forged = JSON.stringify({ ...(JSON.parse((await frame(1, beat, first.digest, 78, true)).text) as object), head: { ...head, seq: 79 } });
      socket?.receive(what === "a command" ? next.text : what === "a point that does not verify" ? JSON.stringify({ type: "point", n: 0, pq: "AAAA" }) : forged);
      expect(socket?.closed).toBe(true);
      expect(held(t)).toEqual(expected);
      expect(t.messages.map((m) => m.offset)).toEqual(["1205:0"]);
      expect(t.confirmed).toEqual([]);
    });

    it("ends for the rejected signer alone when the chain-point deadline of an earlier frame falls during the wait", async () => {
      const first = await frame(0, command("1205:0"), null, 77);
      const t = await started({ answerVersion: 2, connection: connectionV2 });
      t.sockets[0]?.receive(first.text); // a command without a chain point: its deadline is the heartbeat interval and two seconds
      t.scheduler.advance(3_000);
      t.trust.heedSigner({ epoch: 2, address: OTHER });
      const reason = t.trust.whyRefused(pairOf(VECTORS.signer));
      t.stream.distrust(reason);
      t.scheduler.advance(4_001); // past the deadline at 7,001 ms, before the wait ends at 8,000 ms
      expect(t.sockets[0]?.closed).toBe(true);
      expect(t.problems).toEqual([reason]);
    });

    it("sends no quote request on the rejected signer's socket, and a second verdict does not extend the wait", async () => {
      const { t, socket } = await rejected();
      t.stream.setQuotes({ account: "0x0000000000000000000000000000000000000abc", markets: [1] });
      expect(socket?.sent).toEqual([]);
      t.scheduler.advance(3_000);
      t.stream.distrust("again");
      t.scheduler.advance(2_000);
      expect(socket?.closed).toBe(true);
    });

    it("closes at once for a verdict that does not name a rejected signer", async () => {
      const t = await started({ answerVersion: 2, connection: connectionV2 });
      t.stream.distrust("The server could not be verified.");
      expect(t.sockets[0]?.closed).toBe(true);
    });

    it("does not wind down a version 1 stream", async () => {
      const t = await started();
      t.trust.heedSigner({ epoch: 2, address: OTHER });
      t.stream.distrust(t.trust.whyRefused(pairOf(VECTORS.signer)));
      expect(t.sockets[0]?.closed).toBe(true);
    });

    it("holds each artefact with the key that signed it and the path of the connection", async () => {
      const { t, first, socket } = await rejected();
      socket?.receive(signer.point(0, first.digest));
      expect(t.evidence.all()[0]).toMatchObject({ source: { kind: "frame", pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${connectionV2.challenge}` }, signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID } });
    });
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
