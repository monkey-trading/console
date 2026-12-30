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

  it("holds the frame that a bare chain point covers with the point's signature, and none for a point the verifier refuses", () => {
    for (const accepts of [true, false]) {
      const sockets: FakeSocket[] = [];
      const named = { head: { epoch: "1", turn: "0", position: 0, seq: "40", prefix: `0x${"aa".repeat(32)}` }, inner: `0x${"bb".repeat(32)}` };
      const naming: Verifier = { ...acceptAll, openFrames: () => ({ ...acceptingFrames(), history: () => named, confirmPoint: () => (accepts ? { ok: true } : { ok: false, reason: "no" }) }) };
      const d = deps(sockets, naming, 2);
      void scanForMarks(d, 40, BUDGET, RULES, SESSIONS).catch(() => {});
      sockets[0]?.receive(JSON.stringify({ v: 3, n: 0, time: 1_000, head: named.head, msg: JSON.stringify(prices(40, 10_000, "100")), sig: "0x00" }));
      sockets[0]?.receive(JSON.stringify({ type: "point", n: 0, pq: "covering" }));
      expect(d.evidence.all().map((e) => e.signatures.pq), accepts ? "accepted" : "refused").toEqual([accepts ? "covering" : null]);
    }
  });

  it("holds the frame and the bare chain point that arrive once the scan's signer was refused, then ends the scan", () => {
    const sockets: FakeSocket[] = [];
    const named = { head: { epoch: "1", turn: "0", position: 0, seq: "40", prefix: `0x${"aa".repeat(32)}` }, inner: `0x${"bb".repeat(32)}` };
    const naming: Verifier = { ...acceptAll, openFrames: () => ({ ...acceptingFrames(), history: () => named }) };
    const d = deps(sockets, naming, 2);
    let refused = false;
    const scan = scanForMarks(d, 40, BUDGET, RULES, SESSIONS, () => refused);
    const settled = scan.catch((error: Error) => error.message);
    sockets[0]?.receive(JSON.stringify({ v: 3, n: 0, time: 1_000, head: named.head, msg: JSON.stringify(prices(40, 10_000, "100")), sig: "0x00" }));
    refused = true;
    sockets[0]?.receive(JSON.stringify({ type: "point", n: 0, pq: "covering" }));
    expect(d.evidence.all().map((e) => e.signatures.pq)).toEqual(["covering"]);
    return expect(settled).resolves.toBe("The scan was cancelled.");
  });
});
