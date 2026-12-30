/** Tests for the bounded record of the histories verified answers and frames named. */

import { describe, expect, it } from "vitest";

import { type Evidence, EVIDENCE_LIMIT, HistoryEvidence, POINT_LIMIT } from "./history-evidence";

const SIGNER = { address: "0x0000000000000000000000000000000000000001", pqKeyId: `0x${"01".repeat(32)}` };
const answer = (seq: number, pq: string | null = "pq", prefix = `0x${"aa".repeat(32)}`): Evidence => ({
  source: { kind: "answer", method: "GET", pathAndQuery: "/v1/house", seq },
  timeMs: seq, signer: SIGNER, history: { head: { epoch: "1", turn: "0", position: 0, seq: String(seq), prefix }, inner: `0x${"bb".repeat(32)}` }, signatures: { ecdsa: "0x01", pq },
});

describe("the history evidence", () => {
  it("holds one artefact for each distinct history, the first seen, oldest first", () => {
    const held = new HistoryEvidence();
    held.record(answer(1));
    held.record(answer(2));
    held.record({ ...answer(1), timeMs: 99 });
    expect(held.all().map((e) => [e.history.head.seq, e.timeMs])).toEqual([["1", 1], ["2", 2]]);
  });

  it("holds two histories at one seq, which is what a conflict is", () => {
    const held = new HistoryEvidence();
    held.record(answer(5));
    held.record(answer(5, "pq", `0x${"cc".repeat(32)}`));
    expect(held.all()).toHaveLength(2);
  });

  it("replaces an artefact with an ML-DSA half missing by one that carries it, and never the reverse", () => {
    const held = new HistoryEvidence();
    held.record(answer(1, null));
    held.record(answer(1, "pq"));
    expect(held.all()[0]?.signatures.pq).toBe("pq");
    held.record(answer(1, null));
    expect(held.all()[0]?.signatures.pq).toBe("pq");
  });

  it("drops the oldest history past its limit, and returns copies that hold no later change", () => {
    const held = new HistoryEvidence();
    for (let seq = 0; seq <= EVIDENCE_LIMIT; seq += 1) held.record(answer(seq));
    const all = held.all();
    expect(all).toHaveLength(EVIDENCE_LIMIT);
    expect(all[0]?.history.head.seq).toBe("1");
    held.record(answer(EVIDENCE_LIMIT + 1));
    expect(all).toHaveLength(EVIDENCE_LIMIT);
  });

  it("holds the newest bare chain points, up to its limit", () => {
    const held = new HistoryEvidence();
    for (let i = 0; i < POINT_LIMIT + 3; i += 1) held.point({ pathAndQuery: "/v1/stream", text: String(i) });
    expect(held.chainPoints()).toHaveLength(POINT_LIMIT);
    expect(held.chainPoints()[0]?.text).toBe("3");
  });
});
