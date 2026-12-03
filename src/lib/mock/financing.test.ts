import { describe, expect, it } from "vitest";

import { readProof, verifyProof } from "../engine/financing-proof";
import vectors from "../engine/financing-vectors.json";
import type { StreamMessage } from "../engine/types";
import { financingView } from "./financing";
import type { MockState } from "./state";

/** A mock log holding one command whose rollover charged the vectors' accounts, logged out of order. */
function stateWith(seq: number): MockState {
  const events = [...vectors.accounts].reverse().flatMap((vector) => [...vector.charges].reverse().map((charge) => ({ type: "financing" as const, account: vector.account, market: charge.market, amount: charge.amount })));
  const message: StreamMessage = { offset: `${seq}:0`, type: "command", seq, ts: 1_000, cmd: { type: "tick" }, events };
  return { log: [message] } as unknown as MockState;
}

describe("financingView", () => {
  it("builds the rollover's root as the engine does, and a proof of each account, first, middle and odd last, that verifies against it", () => {
    for (const [index, vector] of vectors.accounts.entries()) {
      const rollover = financingView(stateWith(9), vector.account, 9)?.rollovers[0];
      expect(rollover?.root).toBe(vectors.root);
      expect(rollover?.proof).toMatchObject({ account: vector.account, charges: vector.charges, index, count: 3 });
      const proof = rollover?.proof ? readProof(rollover.proof) : null;
      expect(proof !== null && rollover !== undefined && verifyProof(proof, rollover.root)).toBe(true);
    }
  });

  it("holds no proof for an account the rollover did not charge, and nothing for a command it does not hold", () => {
    expect(financingView(stateWith(9), "0x00000000000000000000000000000000000000ff", 9)?.rollovers[0]?.proof).toBeNull();
    expect(financingView(stateWith(9), vectors.accounts[0]?.account ?? "", 10)).toBeNull();
  });
});
