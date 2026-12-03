import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import { FIRST_READ, STALE_STATUS, readWaiting, waitingAnnouncement, type WaitingReads } from "./deposit-wait-reads";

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
    const read = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect(read.deposits.find((deposit) => deposit.chainRef === "0xh:0")).toEqual({ chainRef: "0xh:0", amount: "250", held: true, reason: "payer_sanctioned" });
    expect(fake.asked).toEqual(["deposit_pending:", "deposit_held:", "deposit_pending:100"]);
  });

  it("goes on scanning older events a stretch a read, and keeps a deposit an earlier read found further back", async () => {
    // Eleven hundred newer waits whose deposits were all credited, and one still waiting behind them: past what one read scans.
    const newer = Array.from({ length: 1_100 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 10_000 - i));
    const gone = Object.fromEntries(newer.map((event) => [event.type === "deposit_pending" ? event.chain_ref : "", "gone" as const]));
    const fake = reads([...newer, screened("deposit_pending", "0xold:0", "payer_unknown", 5)], { pending: gone });
    const first = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect([first.deposits, first.carry.resume]).toEqual([[], { deposit_pending: "1000" }]);
    const second = await readWaiting(fake, ACCOUNT, first.carry);
    expect(second.deposits).toEqual([{ chainRef: "0xold:0", amount: "250", held: false, reason: "payer_unknown" }]);
    // The next read finds it in its newest stretch no more, but keeps it while its route still holds it.
    const third = await readWaiting(fake, ACCOUNT, { ...second.carry, resume: {} });
    expect(third.deposits).toEqual(second.deposits);
  });

  it("drops a deposit its route no longer holds, as one credited since", async () => {
    const read = await readWaiting(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)], { pending: { "0xa:1": "gone" } }), ACCOUNT, FIRST_READ);
    expect(read).toMatchObject({ deposits: [], unconfirmed: false });
  });

  it("takes a waiting deposit's reason from its newest event, and a held one over an older wait", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "account_unknown", 8), screened("deposit_pending", "0xa:1", "eligibility_required", 4), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect((await readWaiting(reads(events), ACCOUNT, FIRST_READ)).deposits).toEqual([
      { chainRef: "0xb:0", amount: "250", held: true, reason: "payer_sanctioned" },
      { chainRef: "0xa:1", amount: "250", held: false, reason: "account_unknown" },
    ]);
  });

  it("keeps what the newest event says of a deposit whose route fails, and says the status is unconfirmed", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_missing", 9), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect(await readWaiting(reads(events, { held: { "0xb:0": "fail" } }), ACCOUNT, FIRST_READ)).toMatchObject({ deposits: [{ chainRef: "0xb:0", amount: "250", held: true, reason: "payer_missing" }], unconfirmed: true });
  });

  it("rejects when the history cannot be read, so the page keeps what it showed", async () => {
    const failing: WaitingReads = { ...reads([]), history: () => Promise.reject(new Error("busy")) };
    await expect(readWaiting(failing, ACCOUNT, FIRST_READ)).rejects.toThrow("busy");
  });
});

describe("waitingAnnouncement", () => {
  const waiting = { chainRef: "0xa:1", amount: "250", held: false, reason: "payer_unknown" as const };
  const state = (deposits: typeof waiting[] | { chainRef: string; amount: string; held: boolean; reason: AccessReject }[], unconfirmed = false) => ({ deposits, unconfirmed });

  it("says nothing for a first read that finds none, or a read that changes nothing", () => {
    expect(waitingAnnouncement(null, state([]))).toBeNull();
    expect(waitingAnnouncement(state([waiting]), state([waiting]))).toBeNull();
  });

  it("announces each deposit's state when one appears, its reason changes or its status can no longer be confirmed", () => {
    const why = "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.";
    expect(waitingAnnouncement(null, state([waiting]))).toBe(why);
    expect(waitingAnnouncement(state([waiting]), state([{ ...waiting, reason: "account_unknown" }]))).toBe("This deposit is waiting because the eligibility check has not yet been able to confirm your account.");
    expect(waitingAnnouncement(state([waiting]), state([waiting], true))).toBe(`${why} ${STALE_STATUS}`);
  });

  it("announces that none waits once the last has gone", () => {
    expect(waitingAnnouncement(state([waiting]), state([]))).toBe("None of your deposits is waiting for the eligibility check any more.");
  });
});
