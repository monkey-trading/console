/** Tests for the log scan of a deployment that marks the server as serving version 2. */

import { describe, expect, it } from "vitest";

import { scanForMarks } from "./live-marks";
import { BUDGET, deps, RULES, SESSIONS } from "./live-marks-kit";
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
});
