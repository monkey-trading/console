/** Tests for the signer naming's refusals by the signer pair: a read of the vault puts aside an enclave's pair, never only its address. */

import { describe, expect, it } from "vitest";

import { SignerNaming, SIGNER_AWAITING_VAULT, SIGNER_SUPERSEDED } from "./signer-naming";
import { MOCK_PQ_KEY, pairOf } from "./test-kit";

const OLD = "0x00000000000000000000000000000000000000a1";
const OTHER_KEY_ID = `0x${"ab".repeat(32)}`;
const NEW = "0x00000000000000000000000000000000000000b2";

describe("refusals by the signer pair", () => {
  it("puts aside a key the vault names at its address with another ML-DSA key, and takes it back once the vault names its pair", () => {
    const naming = new SignerNaming();
    naming.vaultSays(pairOf(OLD), pairOf(OLD, OTHER_KEY_ID));
    expect(naming.refuses(pairOf(OLD))).toBe(true);
    naming.vaultSays(pairOf(OLD), pairOf(OLD));
    expect(naming.refuses(pairOf(OLD))).toBe(false);
  });

  it("keeps a pair the vault retired refused when the pair that replaces it keeps its address, whatever a word or a later check says", async () => {
    const retired = pairOf(OLD);
    const replacement = pairOf(OLD, OTHER_KEY_ID);
    const naming = new SignerNaming();
    naming.vaultSays(retired, replacement);
    expect([naming.refuses(retired), naming.refuses(replacement)]).toEqual([true, false]);
    // The replacement's own check, a read of the vault naming it and a word naming its address at a later epoch.
    await expect(naming.refusal({ ...replacement, pqPublicKey: MOCK_PQ_KEY }, true)).resolves.toBeNull();
    naming.vaultSays(replacement, replacement);
    naming.judge(OLD, { signer: { epoch: 9, address: OLD } });
    expect([naming.refuses(retired), naming.refuses(replacement), naming.why(retired)]).toEqual([true, false, SIGNER_SUPERSEDED]);
    await expect(naming.refusal({ ...retired, pqPublicKey: MOCK_PQ_KEY }, true)).resolves.toEqual({ reason: SIGNER_SUPERSEDED, vaultLifts: false });
    expect(naming.refuses(replacement)).toBe(false);
  });

  it("gives the vault's refusal of a pair over an earlier word's reason for its address", async () => {
    const naming = new SignerNaming();
    naming.judge(null, { signer: { epoch: 1, address: NEW } });
    await expect(naming.refusal({ ...pairOf(OLD), pqPublicKey: MOCK_PQ_KEY }, false)).resolves.toMatchObject({ reason: SIGNER_AWAITING_VAULT });
    naming.vaultSays(pairOf(OLD), pairOf(NEW));
    expect(naming.why(pairOf(OLD))).toBe(SIGNER_SUPERSEDED);
    await expect(naming.refusal({ ...pairOf(OLD), pqPublicKey: MOCK_PQ_KEY }, false)).resolves.toMatchObject({ reason: SIGNER_SUPERSEDED });
  });
});
