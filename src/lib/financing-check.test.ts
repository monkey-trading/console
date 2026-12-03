import { describe, expect, it } from "vitest";

import type { FinancingView } from "./engine/financing-proof";
import vectors from "./engine/financing-vectors.json";
import { chargeLine, checkRollovers, rolloverHeading, seqOfCursor, verdictText } from "./financing-check";

const [a, b, c] = vectors.accounts as [typeof vectors.accounts[number], typeof vectors.accounts[number], typeof vectors.accounts[number]];
const AT = Date.UTC(2026, 11, 2, 22, 0);

/** The server's answer for the second account at one rollover over the vectors' three accounts, with `amount` its second charge. */
function answer(amount = "2.000000001", root = vectors.root): FinancingView {
  return { seq: 42, rollovers: [{ event: "42:7", at: AT, root, proof: { account: b.account, charges: [{ market: 1, amount: "-0.25" }, { market: 3, amount }], index: 1, count: 3, siblings: [a.leaf, c.leaf] } }] };
}

describe("checkRollovers", () => {
  it("confirms charges whose path leads to the rollover's root", () => {
    expect(checkRollovers(answer(), b.account)).toEqual([{ kind: "verified", at: AT, charges: [{ market: 1, amount: -250_000_000n }, { market: 3, amount: 2_000_000_001n }] }]);
  });

  it("shows a changed amount's charges and says they do not match", () => {
    expect(checkRollovers(answer("2.5"), b.account)).toEqual([{ kind: "mismatch", at: AT, charges: [{ market: 1, amount: -250_000_000n }, { market: 3, amount: 2_500_000_000n }] }]);
  });

  it("does not confirm another account's proof, or a malformed one", () => {
    expect(checkRollovers(answer(), a.account)[0]?.kind).toBe("mismatch");
    const malformed: FinancingView = { seq: 42, rollovers: [{ event: "42:7", at: AT, root: vectors.root, proof: { account: "0x1", charges: [], index: 0, count: 1, siblings: [] } }] };
    expect(checkRollovers(malformed, b.account)).toEqual([{ kind: "mismatch", at: AT, charges: [] }]);
  });

  it("says a rollover that charged the account nothing did not charge it", () => {
    expect(checkRollovers({ seq: 42, rollovers: [{ event: "42:7", at: AT, root: vectors.root, proof: null }] }, b.account)).toEqual([{ kind: "uncharged", at: AT }]);
  });
});

describe("the check's words", () => {
  it("names the rollover's time and each charge or credit by market", () => {
    expect(rolloverHeading(AT)).toBe("Overnight financing at 2026-12-02 22:00 UTC");
    const symbolOf = (id: number) => (id === 1 ? "BTC-USD" : "EUR-USD");
    expect(chargeLine({ market: 1, amount: -250_000_000n }, symbolOf)).toBe("BTC-USD: $0.25 credited");
    expect(chargeLine({ market: 3, amount: 2_000_000_001n }, symbolOf)).toBe("EUR-USD: $2.00 charged");
  });

  it("says plainly whether the charges match", () => {
    expect(verdictText({ kind: "verified", at: AT, charges: [] })).toBe("These charges match the record of this overnight financing that the trading server published, so they are confirmed.");
    expect(verdictText({ kind: "mismatch", at: AT, charges: [] })).toBe("These charges do not match the record of this overnight financing that the trading server published, so they cannot be confirmed.");
    expect(verdictText({ kind: "uncharged", at: AT })).toBe("This overnight financing did not charge your account.");
  });
});

describe("seqOfCursor", () => {
  it("reads the command's seq from a history cursor, and nothing from a malformed one", () => {
    expect([seqOfCursor("42:7"), seqOfCursor("x:1"), seqOfCursor("-1:0")]).toEqual([42, null, null]);
  });
});
