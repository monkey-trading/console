import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { HistoryEvent } from "./engine/types";
import { confirmed, waitText, waitingDeposits } from "./deposit-wait";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";

/** A screening event of the deposit `chainRef`, at `cursor`. */
function screened(type: "deposit_pending" | "deposit_held", chainRef: string, reason: AccessReject, cursor: string): HistoryEvent {
  return { type, chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount: "250", reason, cursor, ts: 1_000 };
}

describe("waitingDeposits", () => {
  it("keeps each deposit's newest event from a history read newest first, so one held after waiting reads as held", () => {
    const history: HistoryEvent[] = [
      screened("deposit_held", "0xabc:1", "payer_sanctioned", "9:0"),
      { type: "deposited", account: ACCOUNT, amount: "100", cursor: "8:0", ts: 900 },
      screened("deposit_pending", "0xdef:0", "eligibility_required", "7:0"),
      screened("deposit_pending", "0xabc:1", "payer_unknown", "6:0"),
    ];
    expect(waitingDeposits(history)).toEqual([
      { chainRef: "0xabc:1", cursor: "9:0", amount: "250", held: true, reason: "payer_sanctioned" },
      { chainRef: "0xdef:0", cursor: "7:0", amount: "250", held: false, reason: "eligibility_required" },
    ]);
  });

  it("finds none in a history without screening events", () => {
    expect(waitingDeposits([{ type: "deposited", account: ACCOUNT, amount: "100", cursor: "1:0", ts: 1 }])).toEqual([]);
  });
});

describe("confirmed", () => {
  const waiting = { chainRef: "0xabc:1", cursor: "9:0", amount: "250", held: true, reason: "account_unknown" as const };

  it("drops a deposit its route no longer holds, and takes a hold's reason from its route", () => {
    expect(confirmed(waiting, null)).toBeNull();
    expect(confirmed(waiting, { held: true, reason: "account_sanctioned" })).toEqual({ ...waiting, reason: "account_sanctioned" });
    expect(confirmed({ ...waiting, held: false }, { held: false })).toEqual({ ...waiting, held: false });
  });
});

describe("waitText", () => {
  const AUTOMATIC = "The trading server repeats the check automatically and will credit the deposit as soon as it succeeds. You do not need to do anything.";

  it("says a deposit waiting for the declaration is released by signing it", () => {
    expect(waitText(false, "eligibility_required")).toEqual({ why: "This deposit is waiting because your eligibility has not yet been declared.", action: "The deposit will be credited as soon as you sign the eligibility declaration in the account setup." });
  });

  it("says an unconfirmed account or payer is checked again automatically", () => {
    expect(waitText(false, "account_unknown")).toEqual({ why: "This deposit is waiting because the eligibility check has not yet been able to confirm your account.", action: AUTOMATIC });
    expect(waitText(false, "jurisdiction_unknown")).toEqual(waitText(false, "account_unknown"));
    expect(waitText(false, "payer_unknown")).toEqual({ why: "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.", action: AUTOMATIC });
  });

  it("says a check that could not be made is repeated automatically, for every such reason", () => {
    const reasons: AccessReject[] = ["protocol_inactive", "policy_missing", "evidence_missing", "source_not_configured", "peer_unknown", "source_unavailable", "source_invalid", "evidence_mismatch", "evidence_stale"];
    for (const reason of reasons) expect(waitText(false, reason)).toEqual({ why: "This deposit is waiting because the eligibility check could not be completed when the deposit arrived.", action: AUTOMATIC });
  });

  it("says why a held deposit will not be credited, with no action that releases it", () => {
    expect(waitText(true, "account_sanctioned")).toEqual({ why: "This deposit is held and will not be credited, because the eligibility check identified your account as subject to sanctions.", action: null });
    expect(waitText(true, "payer_sanctioned")).toEqual({ why: "This deposit is held and will not be credited, because the eligibility check identified the address that paid it as subject to sanctions.", action: null });
    expect(waitText(true, "payer_missing")).toEqual({ why: "This deposit is held and will not be credited, because the vault's record of it does not name the address that paid it.", action: null });
    expect(waitText(true, "united_states")).toEqual({ why: "This deposit is held and will not be credited, because it did not pass the eligibility check.", action: null });
  });

  it("says any other waiting reason waits for the check", () => {
    expect(waitText(false, "united_states")).toEqual({ why: "This deposit is waiting for its eligibility check to be completed.", action: AUTOMATIC });
  });

  it("tells an account that has not declared to declare, whatever else its deposit waits for", () => {
    const DECLARE = "The deposit will be credited only once you sign the eligibility declaration in the account setup.";
    const reasons: AccessReject[] = ["payer_unknown", "account_unknown", "source_unavailable", "evidence_stale", "united_states"];
    for (const reason of reasons) expect(waitText(false, reason, false)).toEqual({ why: waitText(false, reason).why, action: DECLARE });
    expect(waitText(false, "eligibility_required", false)).toEqual({ why: "This deposit is waiting because your eligibility has not yet been declared.", action: DECLARE });
  });

  it("says a deposit that waited for a declaration since recorded is credited at the next check", () => {
    expect(waitText(false, "eligibility_required", true)).toEqual({ why: "This deposit was waiting for your eligibility declaration, which has now been recorded.", action: AUTOMATIC });
    expect(waitText(false, "payer_unknown", true)).toEqual(waitText(false, "payer_unknown"));
  });

  it("says the same of a held deposit whether or not the account has declared", () => {
    expect(waitText(true, "payer_sanctioned", false)).toEqual(waitText(true, "payer_sanctioned"));
    expect(waitText(true, "payer_sanctioned", true)).toEqual(waitText(true, "payer_sanctioned"));
  });
});
