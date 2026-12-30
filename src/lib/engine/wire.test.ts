/** Tests that pin the console to the wire formats engine-wire ships in its known-answer vectors. */

import { describe, expect, it } from "vitest";

import { isChallenge, newChallenge, parseFrameMessage, parseSignedFrame, CHALLENGE_HEADER, SEQ_HEADER, SIGNATURE_HEADER, TIME_HEADER } from "./wire";
import { VECTORS, vectorConnection, vectorResponse } from "./test-vectors";

describe("the header and challenge formats", () => {
  it("names the four headers the node sets and exposes", () => {
    expect([CHALLENGE_HEADER, SIGNATURE_HEADER, TIME_HEADER, SEQ_HEADER]).toEqual(["X-Engine-Challenge", "X-Engine-Signature", "X-Engine-Time", "X-Engine-Seq"]);
  });

  it("makes a challenge of 64 lowercase hex characters from 32 random bytes, as every vector's challenge is", () => {
    const challenge = newChallenge((bytes) => bytes.fill(0xab));
    expect(challenge).toBe("ab".repeat(32));
    expect(isChallenge(challenge)).toBe(true);
    for (const v of VECTORS.responses) expect(isChallenge(v.challenge)).toBe(true);
    expect(isChallenge("AB".repeat(32))).toBe(false);
    expect(isChallenge("ab".repeat(31))).toBe(false);
  });

  it("asks the browser for different challenges each time", () => {
    expect(newChallenge()).not.toBe(newChallenge());
  });

  it("matches the vectors' response shape: a 65-byte 0x signature and decimal time and head seq", () => {
    const markets = vectorResponse("markets");
    expect(markets.signature).toMatch(/^0x[0-9a-f]{130}$/);
    expect(Number.isSafeInteger(markets.time_ms) && Number.isSafeInteger(markets.head_seq)).toBe(true);
  });
});

describe("the stream envelope", () => {
  const frames = vectorConnection("three frames").frames;

  it("reads every frame the vectors ship", () => {
    for (const connection of VECTORS.connections) {
      for (const frame of connection.frames) expect(parseSignedFrame(JSON.stringify(frame))).toEqual(frame);
    }
  });

  it("reads every frame of the version 2 connections the vectors ship, each with the head it names", () => {
    for (const connection of VECTORS.connections_v2) {
      for (const frame of connection.frames) {
        const read = parseSignedFrame(JSON.stringify(frame));
        // A frame whose head was removed is no frame; every other one, an altered head included, is read for the verifier to judge.
        if (frame.v === 3 && "head" in frame) expect(read, connection.name).toEqual(frame);
        else expect(read, connection.name).toEqual(frame.v === 3 ? null : frame);
      }
    }
  });

  it("reads a heartbeat and a command from a frame's message, whose head and offset are strings", () => {
    expect(parseFrameMessage(frames[0]?.msg ?? "")).toEqual({ type: "heartbeat", head: "1204:0" });
    expect(parseFrameMessage(frames[1]?.msg ?? "")).toMatchObject({ type: "command", offset: "1205:0", seq: 1205, cmd: { type: "tick" } });
    expect(parseFrameMessage('{"type":"heartbeat","head":null}')).toEqual({ type: "heartbeat", head: null });
  });

  it("reads the PQ-covered log's seal, MAC and signer entries as their offsets alone, and refuses one whose offset is missing or not a string", () => {
    const entries = [
      { offset: "1206:0", type: "pq", seq: 1205, signer: VECTORS.signer, link: `0x${"11".repeat(32)}`, prefix: `0x${"22".repeat(32)}`, signature: "AAAA" },
      { offset: "1206:1", type: "mac", tag: "ab".repeat(32) },
      { offset: "1207:0", type: "signer", pq_public_key: VECTORS.pq_public_key },
    ];
    for (const entry of entries) expect(parseFrameMessage(JSON.stringify(entry))).toEqual({ type: entry.type, offset: entry.offset });
    for (const type of ["pq", "mac", "signer"]) expect([parseFrameMessage(JSON.stringify({ type, offset: 1206 })), parseFrameMessage(JSON.stringify({ type }))], type).toEqual([null, null]);
  });

  it("refuses anything that is not a signed envelope or a known message", () => {
    expect(parseSignedFrame("not json")).toBeNull();
    expect(parseSignedFrame("[]")).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], v: 4 }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], v: 3 }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], v: 3, head: "no" }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], pq: 7 }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], n: 1.5 }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ ...frames[0], msg: { type: "heartbeat" } }))).toBeNull();
    expect(parseSignedFrame(JSON.stringify({ n: 0, time: 1, msg: "{}", sig: "0x" }))).toBeNull();
    expect(parseFrameMessage("nope")).toBeNull();
    expect(parseFrameMessage('{"type":"other"}')).toBeNull();
    expect(parseFrameMessage('{"type":"heartbeat","head":5}')).toBeNull();
  });
});
