/** Tests for the signer pair: two signers are the same only when both halves match. */

import { describe, expect, it } from "vitest";

import { samePair } from "./signer-pair";

const A = { address: `0x${"aa".repeat(20)}`, pqKeyId: `0x${"11".repeat(32)}` };

describe("samePair", () => {
  it("matches a pair with itself, and not one that differs on either half or both", () => {
    const cases: [string, { address: string; pqKeyId: string }, boolean][] = [
      ["the same pair", { ...A }, true],
      ["another address", { ...A, address: `0x${"bb".repeat(20)}` }, false],
      ["another ML-DSA key", { ...A, pqKeyId: `0x${"22".repeat(32)}` }, false],
      ["both halves other", { address: `0x${"bb".repeat(20)}`, pqKeyId: `0x${"22".repeat(32)}` }, false],
    ];
    for (const [name, other, same] of cases) expect([samePair(A, other), samePair(other, A)], name).toEqual([same, same]);
  });
});
