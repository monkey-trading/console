import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import type { WaitingDeposit } from "./deposit-wait";
import { FIRST_READ, SCANNING_STATUS, STALE_STATUS, UNCHECKED_STATUS, afterRead, readWaiting, retentionNote, waitingAnnouncement, type WaitingCarry, type WaitingRead, type WaitingReads } from "./deposit-wait-reads";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";

/** A screening event of the deposit `chainRef` at command `seq`. */
function screened(type: "deposit_pending" | "deposit_held", chainRef: string, reason: AccessReject, seq: number, amount = "250"): HistoryEvent {
  return { type, chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount, reason, cursor: `${seq}:0`, ts: seq };
}

/**
 * Reads over `events`, newest first, paged `size` at a time as the history route pages them, with routes that answer
 * `routes` by reference; `asked` records the history pages read and `checked` the routes asked.
 */
function reads(events: HistoryEvent[], routes: { pending?: Record<string, "held" | "gone" | "fail">; held?: Record<string, "gone" | "fail"> } = {}, size = 100, retained: number | null = null): WaitingReads & { asked: string[]; checked: string[] } {
  const asked: string[] = [];
  const checked: string[] = [];
  return {
    asked,
    checked,
    history: async (_address, params) => {
      asked.push(`${params.kind}:${params.before ?? ""}`);
      const ofKind = events.filter((event) => event.type === params.kind);
      const start = params.before === undefined ? 0 : Number(params.before);
      const page = ofKind.slice(start, start + size);
      return { events: page, next: start + size < ofKind.length ? String(start + size) : null, retained_from_ms: retained } satisfies HistoryPage;
    },
    pendingDeposit: async (chainRef) => {
      checked.push(chainRef);
      const route = routes.pending?.[chainRef];
      if (route === "fail") throw new Error("busy");
      return route === "gone" ? null : { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef };
    },
    heldDeposit: async (chainRef) => {
      checked.push(chainRef);
      const route = routes.held?.[chainRef];
      if (route === "fail") throw new Error("busy");
      return route === "gone" ? null : { deposit: { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef }, reason: "payer_sanctioned" };
    },
  };
}

/** Reads on from `carry` until every deposit found has been checked and the scans have reached the oldest events, as the page's reads do. */
async function readAll(fake: WaitingReads, carry: WaitingCarry): Promise<WaitingRead> {
  let read = await readWaiting(fake, ACCOUNT, carry);
  for (let reads = 1; !read.complete && reads < 200; reads++) read = await readWaiting(fake, ACCOUNT, read.carry);
  return read;
}

describe("readWaiting", () => {
  it("finds a held deposit behind more than a page of newer screening events, reading the history's pages", async () => {
    const newer = Array.from({ length: 15 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 1_000 - i));
    const fake = reads([...newer, screened("deposit_held", "0xh:0", "payer_sanctioned", 10)], {}, 10);
    const read = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect(read.deposits.find((deposit) => deposit.chainRef === "0xh:0")).toEqual({ chainRef: "0xh:0", cursor: "10:0", amount: "250", held: true, reason: "payer_sanctioned" });
    expect(fake.asked).toEqual(["deposit_pending:", "deposit_held:", "deposit_pending:10"]);
  });

  it("goes on scanning older events a stretch a read, and keeps a deposit an earlier read found further back", async () => {
    // Eleven hundred newer waits whose deposits were all credited, and one still waiting behind them: past what one read scans.
    const newer = Array.from({ length: 1_100 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 10_000 - i));
    const gone = Object.fromEntries(newer.map((event) => [event.type === "deposit_pending" ? event.chain_ref : "", "gone" as const]));
    const fake = reads([...newer, screened("deposit_pending", "0xold:0", "payer_unknown", 5)], { pending: gone });
    const first = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect([first.deposits, first.carry.resume, first.complete]).toEqual([[], { deposit_pending: "1000" }, false]);
    // Its routes asked twenty a read, the credited waits are passed over, and the wait behind them is found.
    const second = await readAll(fake, first.carry);
    expect(second.deposits).toEqual([{ chainRef: "0xold:0", cursor: "5:0", amount: "250", held: false, reason: "payer_unknown" }]);
    expect(second.complete).toBe(true);
    // The next read finds it in its newest stretch no more, but keeps it while its route still holds it, and stays complete as its scan starts again.
    const third = await readWaiting(fake, ACCOUNT, { ...second.carry, resume: {} });
    expect([third.deposits, third.complete, third.carry.resume]).toEqual([second.deposits, true, { deposit_pending: "1000" }]);
  });

  it("drops a deposit its route no longer holds, as one credited since", async () => {
    const read = await readWaiting(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)], { pending: { "0xa:1": "gone" } }), ACCOUNT, FIRST_READ);
    expect(read).toMatchObject({ deposits: [], unconfirmed: false });
  });

  it("takes a waiting deposit's reason from its newest event, and a held one over an older wait", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "account_unknown", 8), screened("deposit_pending", "0xa:1", "eligibility_required", 4), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect((await readWaiting(reads(events), ACCOUNT, FIRST_READ)).deposits).toEqual([
      { chainRef: "0xb:0", cursor: "9:0", amount: "250", held: true, reason: "payer_sanctioned" },
      { chainRef: "0xa:1", cursor: "8:0", amount: "250", held: false, reason: "account_unknown" },
    ]);
  });

  it("keeps what the newest event says of a deposit whose route fails, and says the status is unconfirmed", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_missing", 9), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect(await readWaiting(reads(events, { held: { "0xb:0": "fail" } }), ACCOUNT, FIRST_READ)).toMatchObject({ deposits: [{ chainRef: "0xb:0", cursor: "9:0", amount: "250", held: true, reason: "payer_missing" }], unconfirmed: true });
  });

  it("keeps deposits found in different reads newest first, and a deposit's newer state over an older event found later", async () => {
    // Fifteen hundred waits since credited, with A's newest event in the first read's older stretch, and B and an older event of A in the second's.
    const events = Array.from({ length: 1_500 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 100_000 - i));
    events[700] = screened("deposit_pending", "0xa:0", "account_unknown", 100_000 - 700);
    events[1_200] = screened("deposit_pending", "0xb:0", "payer_unknown", 100_000 - 1_200);
    events[1_300] = screened("deposit_pending", "0xa:0", "eligibility_required", 100_000 - 1_300);
    const gone = Object.fromEntries(Array.from({ length: 1_500 }, (_, i) => [`0xp:${i}`, "gone" as const]));
    const fake = reads(events, { pending: gone });
    const first = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect(first.carry.queue.some((deposit) => deposit.chainRef === "0xa:0")).toBe(true);
    const second = await readAll(fake, first.carry);
    expect(second.deposits).toEqual([
      { chainRef: "0xa:0", cursor: "99300:0", amount: "250", held: false, reason: "account_unknown" },
      { chainRef: "0xb:0", cursor: "98800:0", amount: "250", held: false, reason: "payer_unknown" },
    ]);
  });

  it("asks at most twenty routes a read, and asks no route again that held nothing until a newer event of its deposit", async () => {
    // Thirty waits since credited, newest first, and a hold behind them.
    const events = [...Array.from({ length: 30 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 1_000 - i)), screened("deposit_held", "0xh:0", "payer_sanctioned", 10)];
    const pending: Record<string, "held" | "gone" | "fail"> = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`0xp:${i}`, "gone" as const]));
    const fake = reads(events, { pending });
    const first = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect([fake.checked.length, first.deposits, first.complete]).toEqual([20, [], false]);
    fake.checked.length = 0;
    const second = await readWaiting(fake, ACCOUNT, first.carry);
    expect([fake.checked.length, second.deposits.map((deposit) => deposit.chainRef), second.complete]).toEqual([11, ["0xh:0"], true]);
    fake.checked.length = 0;
    const third = await readWaiting(fake, ACCOUNT, second.carry);
    expect([fake.checked, third.deposits]).toEqual([["0xh:0"], second.deposits]);
    // A newer event of a deposit whose route held nothing is checked again.
    events.unshift(screened("deposit_pending", "0xp:3", "payer_unknown", 2_000));
    pending["0xp:3"] = "held";
    fake.checked.length = 0;
    const fourth = await readWaiting(fake, ACCOUNT, third.carry);
    expect([fake.checked.sort(), fourth.deposits.map((deposit) => deposit.chainRef)]).toEqual([["0xh:0", "0xp:3"], ["0xp:3", "0xh:0"]]);
  });

  it("checks every shown deposit in turn past twenty, and a route that failed first", async () => {
    const events = Array.from({ length: 25 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "payer_unknown", 1_000 - i));
    const pending: Record<string, "held" | "gone" | "fail"> = { "0xp:24": "fail" };
    const fake = reads(events, { pending });
    const first = await readWaiting(fake, ACCOUNT, FIRST_READ);
    expect([first.deposits.length, first.carry.queue.length, first.complete]).toEqual([20, 5, false]);
    fake.checked.length = 0;
    // The five never checked come first, then fifteen of those shown; the oldest's route fails, and it shows unconfirmed.
    const second = await readWaiting(fake, ACCOUNT, first.carry);
    expect(fake.checked.slice(0, 5)).toEqual(["0xp:20", "0xp:21", "0xp:22", "0xp:23", "0xp:24"]);
    expect([second.deposits.length, second.unconfirmed, second.complete]).toEqual([25, true, true]);
    fake.checked.length = 0;
    // The failed route first, then the five shown deposits the last read left unasked.
    const third = await readWaiting(fake, ACCOUNT, second.carry);
    expect(fake.checked.slice(0, 6)).toEqual(["0xp:24", "0xp:15", "0xp:16", "0xp:17", "0xp:18", "0xp:19"]);
    expect(third.deposits.map((deposit) => deposit.chainRef)).toEqual(events.map((event) => (event.type === "deposit_pending" ? event.chain_ref : "")));
  });

  it("states from when the history is held, or null while the server holds the whole of it", async () => {
    const events = [screened("deposit_pending", "0xa:1", "payer_unknown", 5)];
    expect((await readWaiting(reads(events), ACCOUNT, FIRST_READ)).retainedFromMs).toBeNull();
    expect((await readWaiting(reads([], {}, 100, 1_764_000_000_000), ACCOUNT, FIRST_READ)).retainedFromMs).toBe(1_764_000_000_000);
  });

  it("rejects when the history cannot be read, so the page keeps what it showed", async () => {
    const failing: WaitingReads = { ...reads([]), history: () => Promise.reject(new Error("busy")) };
    await expect(readWaiting(failing, ACCOUNT, FIRST_READ)).rejects.toThrow("busy");
  });
});

const waiting: WaitingDeposit = { chainRef: "0xa:1", cursor: "5:0", amount: "250", held: false, reason: "payer_unknown" };
const state = (deposits: WaitingDeposit[], unconfirmed = false, complete = true) => ({ deposits, unconfirmed, complete });
const NONE_WAITING = "None of your deposits is waiting for the eligibility check.";
const WHY = "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.";

describe("waitingAnnouncement", () => {
  it("says nothing for a first read that finds none, or a read that changes nothing", () => {
    expect(waitingAnnouncement(null, state([]))).toBeNull();
    expect(waitingAnnouncement(state([waiting]), state([waiting]))).toBeNull();
  });

  it("announces each deposit's amount and state when one appears, its reason changes or its status can no longer be confirmed", () => {
    expect(waitingAnnouncement(null, state([waiting]))).toBe(`Your deposit of 250 USDC is waiting. ${WHY}`);
    expect(waitingAnnouncement(state([waiting]), state([{ ...waiting, reason: "account_unknown" }]))).toBe("Your deposit of 250 USDC is waiting. This deposit is waiting because the eligibility check has not yet been able to confirm your account.");
    expect(waitingAnnouncement(state([waiting]), state([waiting], true))).toBe(`Your deposit of 250 USDC is waiting. ${WHY} ${STALE_STATUS}`);
    expect(waitingAnnouncement(null, state([{ ...waiting, held: true, reason: "payer_sanctioned" }]))).toMatch(/^Your deposit of 250 USDC is held\. This deposit is held/);
  });

  it("tells a deposit that replaced another for the same reason apart by its amount", () => {
    const replacement = { ...waiting, chainRef: "0xc:0", cursor: "7:0", amount: "1000" };
    expect(waitingAnnouncement(state([waiting]), state([replacement]))).toBe(`Your deposit of 1,000 USDC is waiting. ${WHY}`);
  });

  it("says what a waiting deposit needs given the declaration", () => {
    expect(waitingAnnouncement(null, state([{ ...waiting, reason: "eligibility_required" }]), true)).toBe("Your deposit of 250 USDC is waiting. This deposit was waiting for your eligibility declaration, which has now been recorded.");
  });

  it("announces that none waits once the last has gone", () => {
    expect(waitingAnnouncement(state([waiting]), state([]))).toBe(NONE_WAITING);
  });

  it("says older deposits are still being checked while the scan has not reached the oldest events, and that none waits once it has", () => {
    expect(waitingAnnouncement(null, state([], false, false))).toBe(SCANNING_STATUS);
    expect(waitingAnnouncement(state([waiting]), state([], false, false))).toBe(SCANNING_STATUS);
    expect(waitingAnnouncement(null, state([waiting], false, false))).toBe(`Your deposit of 250 USDC is waiting. ${WHY} ${SCANNING_STATUS}`);
    expect(waitingAnnouncement(state([], false, false), state([]))).toBe(NONE_WAITING);
  });
});

describe("afterRead", () => {
  const read = (deposits: WaitingDeposit[], complete = true): WaitingRead => ({ deposits, unconfirmed: false, complete, carry: { ...FIRST_READ, known: deposits }, retainedFromMs: null });
  const RECOVERED = "Your deposits have been checked again, and none is waiting for the eligibility check.";

  it("announces a failure once, keeping the deposits, and the deposits' state again on the success after it", () => {
    const shown = afterRead(null, read([waiting]));
    expect(shown).toEqual({ read: read([waiting]), failed: false, announced: `Your deposit of 250 USDC is waiting. ${WHY}`, declared: null });
    const failed = afterRead(shown, null);
    expect(failed).toEqual({ read: read([waiting]), failed: true, announced: STALE_STATUS, declared: null });
    expect(afterRead(failed, null)).toEqual(failed);
    expect(afterRead(failed, read([waiting]))).toEqual(shown);
  });

  it("says nothing could be checked when a read fails with nothing shown, and that none waits on the success after it", () => {
    const failed = afterRead(null, null);
    expect(failed).toEqual({ read: null, failed: true, announced: UNCHECKED_STATUS, declared: null });
    expect(afterRead(failed, read([]))).toEqual({ read: read([]), failed: false, announced: RECOVERED, declared: null });
    expect(afterRead(afterRead(afterRead(null, read([])), null), read([])).announced).toBe(RECOVERED);
  });

  it("says older deposits are still being checked on a success after a failure that has not reached the oldest events", () => {
    expect(afterRead(afterRead(null, null), read([], false)).announced).toBe(SCANNING_STATUS);
  });

  it("announces the deposits again in the words the declaration now gives, though they have not changed", () => {
    const required = { ...waiting, reason: "eligibility_required" as const };
    const unknown = afterRead(null, read([required]), null);
    expect(unknown.announced).toBe("Your deposit of 250 USDC is waiting. This deposit is waiting because your eligibility has not yet been declared.");
    const declared = afterRead(unknown, read([required]), true);
    expect(declared).toMatchObject({ announced: "Your deposit of 250 USDC is waiting. This deposit was waiting for your eligibility declaration, which has now been recorded.", declared: true });
    expect(afterRead(declared, read([required]), true).announced).toBe(declared.announced);
    // A change of declaration that changes no words keeps what was announced.
    const payer = afterRead(null, read([waiting]), null);
    expect(afterRead(payer, read([waiting]), false)).toMatchObject({ announced: payer.announced, declared: false });
  });

  it("keeps the text announced before through a read that changes nothing", () => {
    const shown = afterRead(null, read([waiting]));
    expect(afterRead(shown, read([waiting])).announced).toBe(shown.announced);
  });
});

describe("retentionNote", () => {
  it("says from when deposits are checked, in UTC with the year", () => {
    expect(retentionNote(Date.UTC(2026, 10, 3, 4, 0))).toBe("Deposits made before 2026-11-03 04:00 UTC are not checked here, so one of them that is still waiting or held would not be shown.");
  });
});
