/** The proofs a claim holds from earlier snapshots, which the vault pays sooner than the node's latest (monkey-trading/console#637). */

import { describe, expect, it } from "vitest";

import type { EntitlementProof } from "./emissions";
import { checkpointOf, claimProof, heldProof, mergeHolds, NO_HOLDS } from "./claim-standing";

const NOW = 1_800_000_000;
const ME = "0x00000000000000000000000000000000000000a1";
const at = (seq: number, entitled: bigint, payableFrom: number | null | undefined = NOW - 1, account = ME): EntitlementProof => ({
  seq, root: `0x${"11".repeat(32)}`, account, entitled: entitled.toString(), siblings: [], accepted_seq: seq, newest_seq: seq, newest_entitled: entitled.toString(), claimable: true,
  ...(payableFrom === undefined ? {} : { payable_from: payableFrom }),
});

describe("heldProof", () => {
  it("holds the earliest accepted proof while it pays more than the account has claimed", () => {
    const first = at(40, 5n);
    expect(heldProof(null, first, 0n)).toBe(first);
    expect(heldProof(first, at(44, 8n), 2n)).toBe(first);
    expect(heldProof(first, at(44, 8n), null)).toBe(first);
  });

  it("moves to the node's answer once the held proof is claimed, or the answer is at the same or an earlier snapshot, or another account's", () => {
    const first = at(40, 5n);
    const next = at(44, 8n);
    expect(heldProof(first, next, 5n)).toBe(next);
    const again = at(40, 5n, NOW + 10);
    expect(heldProof(first, again, 0n)).toBe(again);
    const older = at(38, 4n);
    expect(heldProof(first, older, 0n)).toBe(older);
    const theirs = at(44, 8n, NOW, "0x00000000000000000000000000000000000000b2");
    expect(heldProof(first, theirs, 0n)).toBe(theirs);
  });

  it("keeps the hold through an answer the vault has not accepted, and holds nothing from one", () => {
    const first = at(40, 5n);
    const unaccepted = { ...at(46, 9n), accepted_seq: null, claimable: false };
    expect(heldProof(first, unaccepted, 0n)).toBe(first);
    expect(heldProof(first, unaccepted, 5n)).toBeNull();
    expect(heldProof(null, unaccepted, 0n)).toBeNull();
    const fromOlderNode: EntitlementProof = { seq: 40, root: `0x${"11".repeat(32)}`, account: ME, entitled: "5", siblings: [] };
    expect(heldProof(null, fromOlderNode, 0n)).toBeNull();
  });
});

describe("heldProof without a time", () => {
  it("takes the later answer's time as the end of its review period, which ends no later", () => {
    const untimed = at(40, 5n, null);
    const next = at(44, 8n, NOW + 3_000);
    expect(heldProof(untimed, next, 0n)).toEqual({ ...untimed, payable_from: NOW + 3_000 });
    expect(heldProof(untimed, at(44, 8n, null), 0n)).toBe(untimed);
  });
});

describe("claimProof", () => {
  const held = at(40, 5n, NOW - 60);
  const latest = at(44, 8n, NOW + 3_000);

  it("sends the held proof while the latest is under review, and the latest once the vault pays it", () => {
    expect(claimProof(latest, held, 2n, NOW)).toBe(held);
    expect(claimProof(latest, held, 2n, NOW + 3_000)).toBe(latest);
  });

  it("sends the held proof the vault's daily limit named even once the latest is payable", () => {
    expect(claimProof(at(44, 8n, NOW - 10), held, 2n, NOW, true)).toBe(held);
    expect(claimProof(at(44, 8n, NOW - 10), held, 5n, NOW, true).seq).toBe(44);
  });

  it("sends the latest when nothing is held that still pays", () => {
    expect(claimProof(latest, null, 2n, NOW)).toBe(latest);
    expect(claimProof(latest, held, 5n, NOW)).toBe(latest);
  });
});

describe("checkpointOf and the review period", () => {
  it("waits with no time while the node cannot read it, and reads none from a node that predates it", () => {
    expect(checkpointOf(at(40, 5n, null), null, NOW)).toBe("review");
    expect(checkpointOf(at(40, 5n, undefined), null, NOW)).toBe("posted");
    expect(checkpointOf(at(40, 5n, NOW + 1), null, NOW)).toBe("review");
    expect(checkpointOf(at(40, 5n, NOW), null, NOW)).toBe("posted");
  });
});

describe("mergeHolds", () => {
  it("keeps the carried earlier proof and its daily limit under the next node's younger answers", () => {
    const carried = { ...NO_HOLDS, emissions: at(40, 5n), limit: { seq: 41, until: NOW + 80_000 }, distribution: { ...at(41, 7n), entitled: "7" } };
    const current = { ...NO_HOLDS, emissions: at(44, 8n), distribution: { ...at(45, 9n) } };
    expect(mergeHolds(carried, current)).toEqual(carried);
    expect(mergeHolds(NO_HOLDS, current)).toEqual(current);
    expect(mergeHolds(carried, NO_HOLDS)).toEqual(carried);
  });

  it("takes the next node's proof at an earlier snapshot, dropping a limit that names another", () => {
    const carried = { ...NO_HOLDS, distribution: at(41, 7n), limit: { seq: 41, until: NOW + 80_000 } };
    const earlier = at(39, 6n);
    expect(mergeHolds(carried, { ...NO_HOLDS, distribution: earlier })).toEqual({ emissions: null, distribution: earlier, limit: null });
  });
});
