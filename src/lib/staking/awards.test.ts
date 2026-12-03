import { describe, expect, it } from "vitest";

import type { AwardsView, AwardWire } from "../engine/award-types";
import { describeEvent } from "../messages";
import { awardsModel } from "./awards";
import { AWARDS_UNAVAILABLE, NO_AWARDS, awardsNote, describeAwardApproved, describeAwardPaid } from "./award-words";

const RECIPIENT = "0x00000000000000000000000000000000000000a1";

/** A High award of 50,000 USDC, as the server answers it, with `paid` of it paid. */
function award(id: number, paid: bigint, overrides: Partial<AwardWire> = {}): AwardWire {
  const amount = 50_000_000_000n;
  return { id, proposal: 900 + id, recipient: RECIPIENT, severity: "high", advisory: `GHSA-aaaa-bbbb-000${id}`, amount: String(amount), paid: String(paid), owed: String(amount - paid), approved_at: 1_874_000_000_000 + id, ...overrides };
}

/** The server's answer, under the launch cap. */
function view(queue: AwardWire[], paid: AwardWire[], paidTotal = "0"): AwardsView {
  return { cap: { excess_bps: 500, max: "50000000000" }, queue, paid, paid_total: paidTotal };
}

describe("awardsModel", () => {
  it("lists the queue oldest first with what each has been paid and owes, the awards paid in full and the total", () => {
    const answer = view([award(2, 12_500_000_000n), award(3, 0n)], [award(1, 50_000_000_000n)], "62500000000");
    expect(awardsModel(answer)).toEqual({
      capBps: 500,
      capMax: 50_000_000_000n,
      queue: [
        { id: 2, advisory: "GHSA-aaaa-bbbb-0002", severity: "high", recipient: RECIPIENT, amount: 50_000_000_000n, paid: 12_500_000_000n, owed: 37_500_000_000n, approvedAt: 1_874_000_000_002 },
        { id: 3, advisory: "GHSA-aaaa-bbbb-0003", severity: "high", recipient: RECIPIENT, amount: 50_000_000_000n, paid: 0n, owed: 50_000_000_000n, approvedAt: 1_874_000_000_003 },
      ],
      paidInFull: [{ id: 1, advisory: "GHSA-aaaa-bbbb-0001", severity: "high", recipient: RECIPIENT, amount: 50_000_000_000n, paid: 50_000_000_000n, owed: 0n, approvedAt: 1_874_000_000_001 }],
      paidTotal: 62_500_000_000n,
    });
  });

  it("holds no award when the server holds none", () => {
    expect(awardsModel(view([], []))).toEqual({ capBps: 500, capMax: 50_000_000_000n, queue: [], paidInFull: [], paidTotal: 0n });
  });

  it("shows nothing of an answer with a malformed award", () => {
    expect(awardsModel(view([award(1, 0n, { owed: "1" })], []))).toBeNull();
    expect(awardsModel(view([award(1, 0n, { amount: "1.5" })], []))).toBeNull();
    expect(awardsModel(view([award(1, 0n, { severity: "severe" as AwardWire["severity"] })], []))).toBeNull();
    expect(awardsModel(view([award(1, 0n, { recipient: "0x01" })], []))).toBeNull();
    expect(awardsModel(view([award(1, 0n, { advisory: 7 as unknown as string })], []))).toBeNull();
    expect(awardsModel(view([award(1.5, 0n)], []))).toBeNull();
    expect(awardsModel(view([award(1, 0n, { approved_at: Number.MAX_SAFE_INTEGER + 2 })], []))).toBeNull();
  });

  it("shows nothing of an answer whose lists are missing", () => {
    expect(awardsModel({ ...view([], []), queue: undefined as unknown as AwardWire[] })).toBeNull();
    expect(awardsModel({ ...view([], []), paid: null as unknown as AwardWire[] })).toBeNull();
  });

  it("shows nothing of a queued award owed nothing, or a paid one still owed something", () => {
    expect(awardsModel(view([award(1, 50_000_000_000n)], []))).toBeNull();
    expect(awardsModel(view([], [award(1, 0n)]))).toBeNull();
  });

  it("shows nothing of a malformed cap or total", () => {
    expect(awardsModel({ ...view([], []), cap: { excess_bps: 500, max: "-1" } })).toBeNull();
    expect(awardsModel({ ...view([], []), cap: { excess_bps: 2.5, max: "50000000000" } })).toBeNull();
    expect(awardsModel(view([], [], "x"))).toBeNull();
  });
});

describe("the awards card's words", () => {
  it("states the cap in two sentences, and one line each with no awards and from a server without them", () => {
    const model = awardsModel(view([], []));
    expect(model && awardsNote(model)).toBe("Approved bug bounty awards are paid from each staking period's surplus before stakers receive their share. Each staking period pays at most 5% of its surplus, and no more than 50,000 USDC, towards awards.");
    expect(NO_AWARDS).toBe("No bug bounty awards have been approved.");
    expect(AWARDS_UNAVAILABLE).toBe("This trading server does not offer bug bounty awards.");
  });

  it("writes a fractional cap without trailing zeros", () => {
    const model = awardsModel({ ...view([], []), cap: { excess_bps: 250, max: "100000000000" } });
    expect(model && awardsNote(model)).toContain("at most 2.5% of its surplus, and no more than 100,000 USDC");
  });
});

describe("the award events in the account's activity", () => {
  const symbolOf = () => "BTC-USD";

  it("describes an approval with its amount, advisory and severity", () => {
    const event = { type: "award_approved" as const, award: 1, proposal: 901, account: RECIPIENT, severity: "critical" as const, advisory: "GHSA-aaaa-bbbb-0001", amount: "250000000000" };
    expect(describeAwardApproved(event)).toBe("A bug bounty award of 250,000 USDC was approved for advisory GHSA-aaaa-bbbb-0001, graded critical severity.");
    expect(describeEvent(event, symbolOf)).toBe(describeAwardApproved(event));
  });

  it("describes a partial payment with what is still owed, and a final one without", () => {
    const partial = { type: "award_paid" as const, award: 1, account: RECIPIENT, epoch: 7, amount: "12500000000", owed: "37500000000" };
    expect(describeAwardPaid(partial)).toBe("A bug bounty award payment of 12,500 USDC was added to your USDC distribution in staking period 7. A further 37,500 USDC of the award is still to be paid.");
    const last = { ...partial, epoch: 8, amount: "37500000000", owed: "0" };
    expect(describeAwardPaid(last)).toBe("A bug bounty award payment of 37,500 USDC was added to your USDC distribution in staking period 8. The award has now been paid in full.");
    expect(describeEvent(last, symbolOf)).toBe(describeAwardPaid(last));
  });
});
