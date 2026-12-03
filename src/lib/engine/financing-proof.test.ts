import { describe, expect, it } from "vitest";

import { leafHash, nodeHash, readProof, verifyProof, type FinancingProofWire } from "./financing-proof";
import vectors from "./financing-vectors.json";

/** The `n`th of the three accounts' vectors. */
function vector(n: number) {
  const found = vectors.accounts[n];
  if (found === undefined) throw new Error(`no vector ${n}`);
  return found;
}

const [a, b, c] = [vector(0), vector(1), vector(2)];

/** The proof of the `n`th account among the three, as the server serves it. */
function proofOf(n: number): FinancingProofWire {
  const siblings = [[b.leaf, c.leaf], [a.leaf, c.leaf], [vectors.node01]][n] ?? [];
  const { account, charges } = vector(n);
  return { account, charges, index: n, count: 3, siblings };
}

/** `wire` read for shape; every vector is well formed. */
function read(wire: FinancingProofWire) {
  const proof = readProof(wire);
  if (proof === null) throw new Error("a malformed vector");
  return proof;
}

describe("the financing commitment's hashes", () => {
  it("hashes each account's leaf over its charges in market order, a credit as a negative amount", () => {
    for (const [n, vector] of vectors.accounts.entries()) {
      const proof = read(proofOf(n));
      expect(leafHash(proof.account, proof.charges)).toBe(vector.leaf);
    }
  });

  it("hashes a node over its two children", () => {
    expect(nodeHash(a.leaf as `0x${string}`, b.leaf as `0x${string}`)).toBe(vectors.node01);
  });
});

describe("verifyProof", () => {
  it("verifies each account's charges against the rollover's root, the odd last leaf carried up", () => {
    expect([0, 1, 2].map((n) => verifyProof(read(proofOf(n)), vectors.root))).toEqual([true, true, true]);
  });

  it("refuses a changed amount, market, account, index or root", () => {
    expect(verifyProof(read({ ...proofOf(1), charges: [{ market: 1, amount: "-0.25" }, { market: 3, amount: "2.000000002" }] }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(0), charges: [{ market: 2, amount: "1.5" }] }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(0), account: "0x00000000000000000000000000000000000000a2" }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(0), index: 1 }), vectors.root)).toBe(false);
    expect(verifyProof(read(proofOf(0)), vectors.node01)).toBe(false);
  });

  it("refuses a path with a sibling missing or one too many, an index past the count, and no charges", () => {
    expect(verifyProof(read({ ...proofOf(0), siblings: [b.leaf] }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(2), siblings: [vectors.node01, a.leaf] }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(2), index: 3 }), vectors.root)).toBe(false);
    expect(verifyProof(read({ ...proofOf(0), charges: [] }), vectors.root)).toBe(false);
  });

  it("verifies a lone account's leaf as the root", () => {
    expect(verifyProof(read({ account: a.account, charges: a.charges, index: 0, count: 1, siblings: [] }), a.leaf)).toBe(true);
  });
});

describe("readProof", () => {
  it("reads nothing of a malformed address, amount, market, hash or index", () => {
    expect(readProof({ ...proofOf(0), account: "0x01" })).toBeNull();
    expect(readProof({ ...proofOf(0), charges: [{ market: 1, amount: "one" }] })).toBeNull();
    expect(readProof({ ...proofOf(0), charges: [{ market: -1, amount: "1" }] })).toBeNull();
    expect(readProof({ ...proofOf(0), siblings: ["0x12"] })).toBeNull();
    expect(readProof({ ...proofOf(0), index: -1 })).toBeNull();
  });
});
