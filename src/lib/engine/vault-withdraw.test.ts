/** Tests for the vault's withdraw call: which authorizations it can pay, and the ML-DSA-65 half's bytes. */

import { describe, expect, it } from "vitest";

import { claimable, pqSignatureBytes } from "./vault-withdraw";
import { PQ_SIGNATURE } from "./wallet-kit";
import type { SignedWithdrawal } from "./withdrawal-types";

const SIGNED: SignedWithdrawal = {
  account: `0x${"aa".repeat(20)}`, amount: "10", nonce: 3, chain_id: 31337, vault: `0x${"dd".repeat(20)}`, signature: `0x${"22".repeat(65)}`, pq_signature: PQ_SIGNATURE, approved_seq: 40,
  authorization: { signer: `0x${"bb".repeat(20)}`, signer_epoch: 1, issued_at: 1_000, expires_at: 87_400, checkpoint_seq: 64, checkpoint_root: `0x${"33".repeat(32)}`, siblings: [] },
};

describe("claimable", () => {
  it("takes an authorization with its approval's seq, its proof and its ML-DSA half, and none missing any of them", () => {
    const missing = [{ ...SIGNED, approved_seq: undefined }, { ...SIGNED, authorization: undefined }, { ...SIGNED, pq_signature: undefined }];
    expect([claimable(SIGNED), ...missing.map(claimable)]).toEqual([true, false, false, false]);
  });
});

describe("pqSignatureBytes", () => {
  it("gives the 3,309 bytes the standard base64 carries, as hex", () => {
    const bytes = Buffer.from(Array.from({ length: 3_309 }, (_, i) => i % 256));
    expect(pqSignatureBytes(bytes.toString("base64"))).toBe(`0x${bytes.toString("hex")}`);
  });

  it("refuses a signature of another length, or one not in standard base64 with padding", () => {
    const refused = [Buffer.alloc(3_308).toString("base64"), Buffer.alloc(3_310).toString("base64"), Buffer.alloc(3_310).toString("base64").replace(/=+$/, ""), Buffer.alloc(3_309, 0xff).toString("base64url"), ` ${PQ_SIGNATURE}`, ""];
    for (const text of refused) expect(() => pqSignatureBytes(text), text.slice(0, 8)).toThrow("approval of this withdrawal could not be read");
  });
});
