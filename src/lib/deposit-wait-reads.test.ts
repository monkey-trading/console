import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { EngineEvent } from "./engine/event-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import type { WaitingDeposit } from "./deposit-wait";
import { EMPTY_VIEW, STALE_STATUS, UNCHECKED_STATUS, concernsWaiting, coverageNote, creditsAccount, loadWaiting, recheckWaiting, waitingStatus, withEvents, type WaitingReads, type WaitingView } from "./deposit-wait-reads";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";

/** A screening event of the deposit `chainRef` at command `seq`. */
function screened(type: "deposit_pending" | "deposit_held", chainRef: string, reason: AccessReject, seq: number, amount = "250"): HistoryEvent {
  return { type, chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount, reason, cursor: `${seq}:0`, ts: seq };
}

type Route = "gone" | "fail";

/**
 * Reads over `events`, newest first, paged `size` at a time as the history route pages them, with routes that answer
 * `routes` by reference (holding the deposit otherwise); `checked` records the routes asked.
 */
function reads(events: HistoryEvent[], routes: { pending?: Record<string, Route>; held?: Record<string, Route> } = {}, size = 100, retained: number | null = null): WaitingReads & { checked: string[] } {
  const checked: string[] = [];
  return {
    checked,
    history: async (_address, params) => {
      const ofKind = events.filter((event) => event.type === params.kind);
      const start = params.before === undefined ? 0 : Number(params.before);
      return { events: ofKind.slice(start, start + size), next: start + size < ofKind.length ? String(start + size) : null, retained_from_ms: retained } satisfies HistoryPage;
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

const row = (chainRef: string, seq: number, overrides: Partial<WaitingDeposit> = {}): WaitingDeposit => ({ chainRef, cursor: `${seq}:0`, amount: "250", held: false, reason: "payer_unknown", ...overrides });
const view = (rows: WaitingDeposit[], overrides: Partial<WaitingView> = {}): WaitingView => ({ ...EMPTY_VIEW, rows, loaded: true, hadRows: rows.length > 0, ...overrides });

describe("loadWaiting", () => {
  it("lists each deposit the screening events last left waiting or held, newest first, as its route reads now", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "account_unknown", 8), screened("deposit_pending", "0xc:0", "payer_unknown", 6), screened("deposit_pending", "0xa:1", "eligibility_required", 4), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    const loaded = await loadWaiting(reads(events, { pending: { "0xc:0": "gone" } }), ACCOUNT, EMPTY_VIEW);
    expect(loaded).toEqual(view([row("0xb:0", 9, { held: true, reason: "payer_sanctioned" }), row("0xa:1", 8, { reason: "account_unknown" })]));
  });

  it("finds a deposit behind more than a page of newer screening events", async () => {
    const newer = Array.from({ length: 15 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 1_000 - i));
    const gone = Object.fromEntries(newer.map((_, i) => [`0xp:${i}`, "gone" as const]));
    const loaded = await loadWaiting(reads([...newer, screened("deposit_pending", "0xold:0", "payer_unknown", 5)], { pending: gone }, 10), ACCOUNT, EMPTY_VIEW);
    expect(loaded).toMatchObject({ rows: [row("0xold:0", 5)], truncated: false });
  });

  it("checks the newest twenty deposits, four routes at a time, and says older ones were left", async () => {
    const events = Array.from({ length: 25 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "payer_unknown", 1_000 - i));
    const fake = reads(events);
    const loaded = await loadWaiting(fake, ACCOUNT, EMPTY_VIEW);
    expect([loaded.rows.length, fake.checked, loaded.truncated]).toEqual([20, events.slice(0, 20).map((_, i) => `0xp:${i}`), true]);
  });

  it("says older deposits were left when the screening events run past the pages a load reads", async () => {
    const events = Array.from({ length: 31 }, (_, i) => screened("deposit_pending", "0xa:1", "payer_unknown", 1_000 - i));
    expect((await loadWaiting(reads(events, {}, 10), ACCOUNT, EMPTY_VIEW)).truncated).toBe(true);
    expect((await loadWaiting(reads(events.slice(0, 30), {}, 10), ACCOUNT, EMPTY_VIEW)).truncated).toBe(false);
  });

  it("keeps what the newest event says of a deposit whose route fails, and says the list may be out of date", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_missing", 9), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect(await loadWaiting(reads(events, { held: { "0xb:0": "fail" } }), ACCOUNT, EMPTY_VIEW)).toMatchObject({ rows: [row("0xb:0", 9, { held: true, reason: "payer_missing" })], stale: true });
  });

  it("states from when the history is held, and remembers that the list has shown a deposit", async () => {
    const loaded = await loadWaiting(reads([], {}, 100, 1_764_000_000_000), ACCOUNT, view([row("0xa:1", 5)]));
    expect(loaded).toMatchObject({ rows: [], retainedFromMs: 1_764_000_000_000, hadRows: true });
  });

  it("rejects when the history cannot be read, so the page keeps what it showed", async () => {
    const failing: WaitingReads = { ...reads([]), history: () => Promise.reject(new Error("busy")) };
    await expect(loadWaiting(failing, ACCOUNT, EMPTY_VIEW)).rejects.toThrow("busy");
  });
});

describe("the account's events", () => {
  const pending = (chainRef: string, reason: AccessReject, account: string | null = ACCOUNT): EngineEvent => ({ type: "deposit_pending", chain_ref: chainRef, account, payer: ACCOUNT, amount: "1000", reason });
  const credit: EngineEvent = { type: "custody_deposit_changed", receipt: { deposit_id: 4, amount: "1000", beneficiary: { kind: "trader", account: ACCOUNT } } };

  it("sets a deposit's row from its waiting or held event, newest first, replacing the row it had", () => {
    const before = view([row("0xa:1", 5)]);
    const held: EngineEvent = { type: "deposit_held", chain_ref: "0xa:1", account: ACCOUNT, payer: ACCOUNT, amount: "250", reason: "payer_sanctioned" };
    expect(withEvents(before, ACCOUNT, 9, [pending("0xc:0", "eligibility_required"), held]).rows).toEqual([row("0xa:1", 9, { cursor: "9:1", held: true, reason: "payer_sanctioned" }), row("0xc:0", 9, { amount: "1000", reason: "eligibility_required" })]);
  });

  it("passes over another account's deposits and the house's, and leaves the list as it was", () => {
    const before = view([]);
    expect(withEvents(before, ACCOUNT, 9, [pending("0xc:0", "payer_unknown", OTHER), pending("0xd:0", "payer_unknown", null)])).toBe(before);
    expect(concernsWaiting(ACCOUNT, [pending("0xc:0", "payer_unknown", OTHER)])).toBe(false);
  });

  it("tells a credit to the account apart from one to another account or the house", () => {
    expect(creditsAccount(ACCOUNT, [credit])).toBe(true);
    expect(creditsAccount(ACCOUNT.toUpperCase().replace("0X", "0x"), [{ type: "deposited", account: ACCOUNT, amount: "1000" }])).toBe(true);
    expect(creditsAccount(ACCOUNT, [{ type: "deposited", account: OTHER, amount: "1000" }])).toBe(false);
    expect(creditsAccount(ACCOUNT, [{ type: "custody_deposit_changed", receipt: { deposit_id: 4, amount: "1000", beneficiary: { kind: "house" } } }])).toBe(false);
    expect(concernsWaiting(ACCOUNT, [credit])).toBe(true);
  });

  it("reads each row's route again, dropping those its route no longer holds", async () => {
    const fake = reads([], { pending: { "0xa:1": "gone" } });
    const rechecked = await recheckWaiting(fake, view([row("0xa:1", 5), row("0xb:0", 4, { held: true, reason: "payer_missing" })]));
    expect([fake.checked, rechecked.rows]).toEqual([["0xa:1", "0xb:0"], [row("0xb:0", 4, { held: true, reason: "payer_sanctioned" })]]);
    expect(rechecked.hadRows).toBe(true);
  });

  it("keeps a row whose route fails on a reading, and says the list may be out of date", async () => {
    expect(await recheckWaiting(reads([], { pending: { "0xa:1": "fail" } }), view([row("0xa:1", 5)]))).toMatchObject({ rows: [row("0xa:1", 5)], stale: true });
  });
});

const WHY = "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.";

describe("waitingStatus", () => {
  it("says nothing while no deposit has waited, and that none waits once the last has gone", () => {
    expect(waitingStatus(EMPTY_VIEW, null)).toBe("");
    expect(waitingStatus(view([]), null)).toBe("");
    expect(waitingStatus(view([], { hadRows: true }), null)).toBe("None of your deposits is waiting for the eligibility check.");
  });

  it("says each deposit's amount and state, and whether that may be out of date", () => {
    expect(waitingStatus(view([row("0xa:1", 5)]), null)).toBe(`Your deposit of 250 USDC is waiting. ${WHY}`);
    expect(waitingStatus(view([row("0xa:1", 5)], { stale: true }), null)).toBe(`Your deposit of 250 USDC is waiting. ${WHY} ${STALE_STATUS}`);
    expect(waitingStatus(view([row("0xa:1", 5, { held: true, reason: "payer_sanctioned" })]), null)).toMatch(/^Your deposit of 250 USDC is held\. This deposit is held/);
    expect(waitingStatus(view([row("0xc:0", 7, { amount: "1000" })]), null)).toBe(`Your deposit of 1,000 USDC is waiting. ${WHY}`);
  });

  it("says nothing could be checked when a read fails with no deposit known, and the state again once one succeeds", () => {
    expect(waitingStatus({ ...EMPTY_VIEW, stale: true }, null)).toBe(UNCHECKED_STATUS);
    expect(waitingStatus(view([row("0xa:1", 5)]), null)).toBe(`Your deposit of 250 USDC is waiting. ${WHY}`);
  });

  it("follows the declaration, so a declaration that changes the words changes what is said", () => {
    const required = view([row("0xa:1", 5, { reason: "eligibility_required" })]);
    expect(waitingStatus(required, null)).toBe("Your deposit of 250 USDC is waiting. This deposit is waiting because your eligibility has not yet been declared.");
    expect(waitingStatus(required, true)).toBe("Your deposit of 250 USDC is waiting. This deposit was waiting for your eligibility declaration, which has now been recorded.");
  });
});

describe("coverageNote", () => {
  it("says older deposits are not checked when a load left some, or from when the history is held, or nothing", () => {
    expect(coverageNote(view([], { truncated: true, retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }))).toBe("Only your most recent deposits are checked here, so an older deposit that is still waiting or held may not be shown.");
    expect(coverageNote(view([], { retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }))).toBe("Deposits made before 2026-11-03 04:00 UTC are not checked here, so one of them that is still waiting or held would not be shown.");
    expect(coverageNote(view([]))).toBeNull();
  });
});
