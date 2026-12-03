import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import { readWaiting, waitingSummary, type WaitingReads } from "./deposit-wait-reads";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";

/** A screening event of the deposit `chainRef` at command `seq`. */
function screened(type: "deposit_pending" | "deposit_held", chainRef: string, reason: AccessReject, seq: number): HistoryEvent {
  return { type, chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount: "250", reason, cursor: `${seq}:0`, ts: seq };
}

/** Reads over `events`, newest first, paged `size` at a time as the history route pages them, with routes that answer `routes` by reference. */
function reads(events: HistoryEvent[], routes: { pending?: Record<string, "held" | "gone" | "fail">; held?: Record<string, "gone" | "fail"> } = {}, size = 100): WaitingReads & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    history: async (_address, params) => {
      asked.push(`${params.kind}:${params.before ?? ""}`);
      const ofKind = events.filter((event) => event.type === params.kind);
      const start = params.before === undefined ? 0 : Number(params.before);
      const page = ofKind.slice(start, start + size);
      return { events: page, next: start + size < ofKind.length ? String(start + size) : null, retained_from_ms: null } satisfies HistoryPage;
    },
    pendingDeposit: async (chainRef) => {
      const route = routes.pending?.[chainRef];
      if (route === "fail") throw new Error("busy");
      return route === "gone" ? null : { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef };
    },
    heldDeposit: async (chainRef) => {
      const route = routes.held?.[chainRef];
      if (route === "fail") throw new Error("busy");
      return route === "gone" ? null : { deposit: { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef }, reason: "payer_sanctioned" };
    },
  };
}

describe("readWaiting", () => {
  it("finds a held deposit behind more than a page of newer screening events, reading the history's pages", async () => {
    const newer = Array.from({ length: 150 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 1_000 - i));
    const fake = reads([...newer, screened("deposit_held", "0xh:0", "payer_sanctioned", 10)], {}, 100);
    const read = await readWaiting(fake, ACCOUNT);
    expect(read.deposits.find((deposit) => deposit.chainRef === "0xh:0")).toEqual({ chainRef: "0xh:0", amount: "250", held: true, reason: "payer_sanctioned" });
    expect(fake.asked).toEqual(["deposit_pending:", "deposit_held:", "deposit_pending:100"]);
  });

  it("drops a deposit its route no longer holds, as one credited since", async () => {
    const read = await readWaiting(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)], { pending: { "0xa:1": "gone" } }), ACCOUNT);
    expect(read).toEqual({ deposits: [], unconfirmed: false });
  });

  it("takes a waiting deposit's reason from its newest event, and a held one over an older wait", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "account_unknown", 8), screened("deposit_pending", "0xa:1", "eligibility_required", 4), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect((await readWaiting(reads(events), ACCOUNT)).deposits).toEqual([
      { chainRef: "0xb:0", amount: "250", held: true, reason: "payer_sanctioned" },
      { chainRef: "0xa:1", amount: "250", held: false, reason: "account_unknown" },
    ]);
  });

  it("keeps what the newest event says of a deposit whose route fails, and says the status is unconfirmed", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_missing", 9), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect(await readWaiting(reads(events, { held: { "0xb:0": "fail" } }), ACCOUNT)).toEqual({ deposits: [{ chainRef: "0xb:0", amount: "250", held: true, reason: "payer_missing" }], unconfirmed: true });
  });

  it("rejects when the history cannot be read, so the page keeps what it showed", async () => {
    const failing: WaitingReads = { ...reads([]), history: () => Promise.reject(new Error("busy")) };
    await expect(readWaiting(failing, ACCOUNT)).rejects.toThrow("busy");
  });
});

describe("waitingSummary", () => {
  const deposit = { chainRef: "0xa:1", amount: "250", reason: "payer_unknown" as const };

  it("says nothing while none waits, and counts the waiting and the held", () => {
    expect(waitingSummary([])).toBe("");
    expect(waitingSummary([{ ...deposit, held: false }])).toBe("One deposit is waiting for the eligibility check.");
    expect(waitingSummary([{ ...deposit, held: true }])).toBe("One deposit is held.");
    expect(waitingSummary([{ ...deposit, held: false }, { ...deposit, held: false }, { ...deposit, held: true }])).toBe("2 deposits are waiting for the eligibility check, and one deposit is held.");
  });
});
