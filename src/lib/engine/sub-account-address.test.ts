import { describe, expect, it } from "vitest";

import vectors from "./sub-account-vectors.json";
import { cloneInitCodeHash, derivedSubAccounts, subAccountAddress } from "./sub-account-address";

describe("the sub-account derivation, against the engine's vectors", () => {
  it("derives every vector's address from its factory, init-code hash, owner and index", () => {
    // The vector at index 2^64 - 1 is not exact as a JSON number, and the console derives indices 0 to 9 only.
    for (const v of vectors.addresses.filter((each) => Number.isSafeInteger(each.index))) expect(subAccountAddress(v.factory, v.owner, v.index, v.init_code_hash as `0x${string}`)).toBe(v.address.toLowerCase());
  });

  it("derives the init-code hash of the factory's own implementation", () => {
    const seen = vectors.addresses.filter((v) => v.factory === "0x5FbDB2315678afecb367f032d93F642f64180aa3");
    expect(seen.length).toBeGreaterThan(0);
    for (const v of seen) expect(cloneInitCodeHash(v.factory)).toBe(v.init_code_hash);
  });

  it("derives each address with no hash given, as the console does", () => {
    for (const v of vectors.addresses.filter((each) => each.factory === "0x5FbDB2315678afecb367f032d93F642f64180aa3")) expect(subAccountAddress(v.factory, v.owner, v.index)).toBe(v.address.toLowerCase());
  });

  it("lists indices 0 to 9", () => {
    const list = derivedSubAccounts("0x5FbDB2315678afecb367f032d93F642f64180aa3", "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
    expect(list.map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(list.map((entry) => entry.account)).size).toBe(10);
  });
});
