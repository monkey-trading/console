/** Tests for the log scan of a deployment that marks the server as serving version 2. */

import { describe, expect, it } from "vitest";

import { scanForMarks } from "./live-marks";
import { BUDGET, deps, prices, RULES, SESSIONS } from "./live-marks-kit";
import { acceptAll, acceptingFrames, type FakeSocket } from "./test-kit";
import type { Verifier } from "./verifier";

describe("a scan of a deployment that marks the server as serving version 2", () => {
  it("opens its connection with version=2 and has the verifier take only version 2 frames", () => {
    const sockets: FakeSocket[] = [];
    const opened: boolean[] = [];
    const watching: Verifier = { ...acceptAll, openFrames: (c) => { opened.push(c.version === 2); return acceptingFrames(); } };
    const d = deps(sockets, watching, 2);
    void scanForMarks(d, 40, BUDGET, RULES, SESSIONS).catch(() => {});
    expect(sockets[0]?.url).toBe(`wss://node.test/v1/stream?signed=1&version=2&challenge=${"ab".repeat(32)}&from=40`);
    expect(opened).toEqual([true]);
  });

  it("holds the history of each frame the verifier takes, with the frame as received and the key that signed it", () => {
    const sockets: FakeSocket[] = [];
    const named = { head: { epoch: "1", turn: "0", position: 0, seq: "40", prefix: `0x${"aa".repeat(32)}` }, inner: `0x${"bb".repeat(32)}` };
    const naming: Verifier = { ...acceptAll, openFrames: () => ({ ...acceptingFrames(), history: () => named }) };
    const d = deps(sockets, naming, 2);
    void scanForMarks(d, 40, BUDGET, RULES, SESSIONS).catch(() => {});
    const text = JSON.stringify({ v: 3, n: 0, time: 1_000, head: named.head, msg: JSON.stringify({ type: "heartbeat", head: null }), sig: "0x00", pq: "pq" });
    sockets[0]?.receive(text);
    expect(d.evidence.all()).toEqual([{
      source: { kind: "frame", pathAndQuery: `/v1/stream?signed=1&version=2&challenge=${"ab".repeat(32)}&from=40`, n: 0 }, timeMs: 1_000,
      signer: { address: d.signer.address, pqKeyId: d.signer.pqKeyId }, history: named, signatures: { ecdsa: "0x00", pq: "pq" },
    }]);
  });

  it("holds the frame that a bare chain point covers, the last one verified, with the point's signature, and none for a point the verifier refuses", () => {
    for (const accepts of [true, false]) {
      const sockets: FakeSocket[] = [];
      const heads = [40, 41].map((seq) => ({ head: { epoch: "1", turn: "0", position: 0, seq: String(seq), prefix: `0x${"aa".repeat(32)}` }, inner: `0x${"bb".repeat(32)}` }));
      let verified = 0;
      const naming: Verifier = { ...acceptAll, openFrames: () => ({ ...acceptingFrames(), history: () => heads[verified - 1] ?? null, verify: (text) => { verified += 1; return { ok: true, msg: (JSON.parse(text) as { msg: string }).msg }; }, confirmPoint: () => (accepts ? { ok: true } : { ok: false, reason: "no" }) }) };
      const d = deps(sockets, naming, 2);
      void scanForMarks(d, 40, BUDGET, RULES, SESSIONS).catch(() => {});
      for (const [n, entry] of heads.entries()) sockets[0]?.receive(JSON.stringify({ v: 3, n, time: 1_000, head: entry.head, msg: JSON.stringify(prices(40 + n, 10_000 + n, "100")), sig: "0x00" }));
      sockets[0]?.receive(JSON.stringify({ type: "point", n: 1, pq: "covering" }));
      expect(d.evidence.all().map((e) => [e.history.head.seq, e.signatures.pq]), accepts ? "accepted" : "refused").toEqual([["40", null], ["41", accepts ? "covering" : null]]);
    }
  });

  it("holds a frame with an ML-DSA signature that arrives once the scan's signer was rejected, and a frame without one is not held, then ends the scan", () => {
    const sockets: FakeSocket[] = [];
    const heads = [40, 41].map((seq) => ({ head: { epoch: "1", turn: "0", position: 0, seq: String(seq), prefix: `0x${"aa".repeat(32)}` }, inner: `0x${"bb".repeat(32)}` }));
    let verified = 0;
    const naming: Verifier = { ...acceptAll, openFrames: () => ({ ...acceptingFrames(), history: () => heads[verified - 1] ?? null, verify: (text) => { verified += 1; return { ok: true, msg: (JSON.parse(text) as { msg: string }).msg }; } }) };
    const d = deps(sockets, naming, 2);
    let refused = false;
    const settled = scanForMarks(d, 40, BUDGET, RULES, SESSIONS, () => refused).catch((error: Error) => error.message);
    const frameAt = (n: number, pq?: string) => JSON.stringify({ v: 3, n, time: 1_000, head: heads[n]?.head, msg: JSON.stringify(prices(40 + n, 10_000 + n, "100")), sig: "0x00", ...(pq === undefined ? {} : { pq }) });
    sockets[0]?.receive(frameAt(0));
    refused = true;
    // The scan ends at the first message after the rejection.
    sockets[0]?.receive(frameAt(1, "covering"));
    expect(d.evidence.all().map((e) => [e.history.head.seq, e.signatures.pq])).toEqual([["40", null], ["41", "covering"]]);
    expect(d.evidence.all()[1]).toMatchObject({ source: { kind: "frame", n: 1 }, signer: { address: d.signer.address, pqKeyId: d.signer.pqKeyId } });
    return expect(settled).resolves.toBe("The scan was cancelled.");
  });
});
