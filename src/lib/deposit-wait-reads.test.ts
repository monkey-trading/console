import { describe, expect, it } from "vitest";

import type { AccessReject } from "./engine/access-types";
import type { EngineEvent } from "./engine/event-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import type { WaitingDeposit } from "./deposit-wait";
import { EMPTY_VIEW, STALE_STATUS, UNCHECKED_STATUS, afterCredit, concernsWaiting, coverageNote, creditsAccount, failedRead, feedReturned, loadWaiting, waitingHeading, waitingStatus, withEvents, type WaitingReads, type WaitingView } from "./deposit-wait-reads";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";

/** A screening event of the deposit `chainRef` at command `seq`. */
function screened(type: "deposit_pending" | "deposit_held", chainRef: string, reason: AccessReject, seq: number, amount = "250"): HistoryEvent {
  return { type, chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount, reason, cursor: `${seq}:0`, ts: seq };
}

/** What the server holds under a reference: waiting, held, neither (credited), or a route that cannot be read. */
type Route = "waiting" | "held" | "gone" | "fail";

/**
 * Reads over `events`, newest first, paged `size` at a time as the history route pages them, with routes answering
 * `routes` by reference, or as its row says it is when not named; `checked` records the routes asked, and `most` the most
 * route reads under way at once.
 */
function reads(events: HistoryEvent[], routes: Record<string, Route> = {}, size = 100, retained: number | null = null): WaitingReads & { checked: string[]; most: () => number } {
  const checked: string[] = [];
  let active = 0;
  let most = 0;
  const answer = async <T,>(kind: string, chainRef: string, holds: (route: Route | undefined) => boolean, value: T): Promise<T | null> => {
    checked.push(`${kind}:${chainRef}`);
    active += 1;
    most = Math.max(most, active);
    await new Promise((resolve) => setTimeout(resolve, 0));
    active -= 1;
    if (routes[chainRef] === "fail") throw new Error("busy");
    return holds(routes[chainRef]) ? value : null;
  };
  return {
    checked,
    most: () => most,
    history: async (_address, params) => {
      const ofKind = events.filter((event) => event.type === params.kind);
      const start = params.before === undefined ? 0 : Number(params.before);
      return { events: ofKind.slice(start, start + size), next: start + size < ofKind.length ? String(start + size) : null, retained_from_ms: retained } satisfies HistoryPage;
    },
    pendingDeposit: (chainRef) => answer("pending", chainRef, (route) => route === undefined || route === "waiting", { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef }),
    heldDeposit: (chainRef) => answer("held", chainRef, (route) => route === undefined || route === "held", { deposit: { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef }, reason: "payer_sanctioned" as const }),
  };
}

const row = (chainRef: string, seq: number, overrides: Partial<WaitingDeposit> = {}): WaitingDeposit => ({ chainRef, cursor: `${seq}:0`, amount: "250", held: false, reason: "payer_unknown", ...overrides });
const view = (rows: WaitingDeposit[], overrides: Partial<WaitingView> = {}): WaitingView => ({ ...EMPTY_VIEW, rows, loaded: true, hadRows: rows.length > 0, ...overrides });

describe("loadWaiting", () => {
  it("lists each deposit the screening events last left waiting or held, newest first, as its route reads now", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "account_unknown", 8), screened("deposit_pending", "0xc:0", "payer_unknown", 6), screened("deposit_pending", "0xa:1", "eligibility_required", 4), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    const loaded = await loadWaiting(reads(events, { "0xc:0": "gone" }), ACCOUNT, EMPTY_VIEW);
    expect(loaded).toEqual(view([row("0xb:0", 9, { held: true, reason: "payer_sanctioned" }), row("0xa:1", 8, { reason: "account_unknown" })]));
  });

  it("finds a deposit behind more than a page of newer screening events", async () => {
    const newer = Array.from({ length: 15 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "source_unavailable", 1_000 - i));
    const gone = Object.fromEntries(newer.map((_, i) => [`0xp:${i}`, "gone" as const]));
    const loaded = await loadWaiting(reads([...newer, screened("deposit_pending", "0xold:0", "payer_unknown", 5)], gone, 10), ACCOUNT, EMPTY_VIEW);
    expect(loaded).toMatchObject({ rows: [row("0xold:0", 5)], truncated: false });
  });

  it("checks the newest twenty deposits, four routes at a time, and says older ones were left", async () => {
    const events = Array.from({ length: 25 }, (_, i) => screened("deposit_pending", `0xp:${i}`, "payer_unknown", 1_000 - i));
    const fake = reads(events);
    const loaded = await loadWaiting(fake, ACCOUNT, EMPTY_VIEW);
    expect([loaded.rows.length, fake.checked, loaded.truncated, fake.most()]).toEqual([20, events.slice(0, 20).map((_, i) => `pending:0xp:${i}`), true, 4]);
  });

  it("says older deposits were left when the screening events run past the pages a load reads", async () => {
    const events = Array.from({ length: 31 }, (_, i) => screened("deposit_pending", "0xa:1", "payer_unknown", 1_000 - i));
    expect((await loadWaiting(reads(events, {}, 10), ACCOUNT, EMPTY_VIEW)).truncated).toBe(true);
    expect((await loadWaiting(reads(events.slice(0, 30), {}, 10), ACCOUNT, EMPTY_VIEW)).truncated).toBe(false);
  });

  it("keeps what the newest event says of a deposit whose route fails, and says the list may be out of date", async () => {
    const events = [screened("deposit_held", "0xb:0", "payer_missing", 9), screened("deposit_pending", "0xb:0", "payer_unknown", 3)];
    expect(await loadWaiting(reads(events, { "0xb:0": "fail" }), ACCOUNT, EMPTY_VIEW)).toMatchObject({ rows: [row("0xb:0", 9, { held: true, reason: "payer_missing" })], stale: true, reload: true });
  });

  it("reads a waiting deposit the pending route no longer holds from the hold route, as one held since", async () => {
    const loaded = await loadWaiting(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)], { "0xa:1": "held" }), ACCOUNT, EMPTY_VIEW);
    expect(loaded.rows).toEqual([row("0xa:1", 5, { held: true, reason: "payer_sanctioned" })]);
  });

  it("keeps deciding a row an event set that the history does not hold yet, by its routes", async () => {
    // The index trails the stream: the row's event is not in the history the load reads.
    const shown = view([row("0xe:0", 50, { amount: "1000", reason: "eligibility_required" })]);
    expect((await loadWaiting(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)]), ACCOUNT, shown)).rows).toEqual([row("0xe:0", 50, { amount: "1000", reason: "eligibility_required" }), row("0xa:1", 5)]);
    expect((await loadWaiting(reads([], { "0xe:0": "gone" }), ACCOUNT, shown)).rows).toEqual([]);
  });

  it("takes a deposit's newer event from the history over an older row", async () => {
    const shown = view([row("0xa:1", 5)]);
    const loaded = await loadWaiting(reads([screened("deposit_held", "0xa:1", "payer_missing", 9)], { "0xa:1": "held" }), ACCOUNT, shown);
    expect(loaded.rows).toEqual([row("0xa:1", 9, { held: true, reason: "payer_sanctioned" })]);
  });

  it("states from when the history is held, and remembers that the list has shown a deposit", async () => {
    const loaded = await loadWaiting(reads([], { "0xa:1": "gone" }, 100, 1_764_000_000_000), ACCOUNT, view([row("0xa:1", 5)]));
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

  it("reads each row's routes again after a credit, dropping those neither route holds", async () => {
    const fake = reads([screened("deposit_pending", "0xz:0", "payer_unknown", 1)], { "0xa:1": "gone" });
    const rechecked = await afterCredit(fake, ACCOUNT, view([row("0xa:1", 5), row("0xb:0", 4, { held: true, reason: "payer_missing" })]));
    expect([[...fake.checked].sort(), rechecked.rows]).toEqual([["held:0xa:1", "held:0xb:0", "pending:0xa:1"], [row("0xb:0", 4, { held: true, reason: "payer_sanctioned" })]]);
    expect(rechecked.hadRows).toBe(true);
  });

  it("keeps a row whose route fails on a reading, says the list may be out of date and owes a load", async () => {
    expect(await afterCredit(reads([], { "0xa:1": "fail" }), ACCOUNT, view([row("0xa:1", 5)]))).toMatchObject({ rows: [row("0xa:1", 5)], stale: true, reload: true });
  });

  it("loads the list after a credit while a load is owed, though an earlier load succeeded, and only a full load settles it", async () => {
    // The load on the stream's return failed: a deposit held during the gap is not yet in the rows.
    const owed = failedRead(view([row("0xa:1", 5)]));
    expect(owed).toMatchObject({ loaded: true, stale: true, reload: true });
    const events = [screened("deposit_held", "0xh:0", "payer_sanctioned", 9), screened("deposit_pending", "0xa:1", "payer_unknown", 5)];
    const loaded = await afterCredit(reads(events), ACCOUNT, owed);
    expect(loaded).toMatchObject({ rows: [row("0xh:0", 9, { held: true, reason: "payer_sanctioned" }), row("0xa:1", 5)], stale: false, reload: false });
    // A load that fails in part still owes one.
    expect(await afterCredit(reads(events, { "0xh:0": "fail" }), ACCOUNT, owed)).toMatchObject({ stale: true, reload: true });
  });

  it("loads the list after a credit while no load has succeeded, since reading the rows known cannot find the rest", async () => {
    const failed: WaitingView = { ...EMPTY_VIEW, stale: true };
    expect(await afterCredit(reads([screened("deposit_pending", "0xa:1", "payer_unknown", 5)]), ACCOUNT, failed)).toMatchObject({ rows: [row("0xa:1", 5)], loaded: true, stale: false });
  });
});

describe("feedReturned", () => {
  it("loads when the stream comes live from its first connection or a gap, and not while it stays live or drops", () => {
    expect(feedReturned("connecting", "live")).toBe(true);
    expect(feedReturned("stale", "live")).toBe(true);
    expect(feedReturned("live", "live")).toBe(false);
    expect(feedReturned("live", "stale")).toBe(false);
    expect(feedReturned("stale", "connecting")).toBe(false);
  });
});

const WHY = "This deposit is waiting because the eligibility check has not yet been able to confirm the address that paid it.";
const AUTOMATIC = "The trading server repeats the check automatically and will credit the deposit as soon as it succeeds. You do not need to do anything.";
const SAID = `Your deposit of 250 USDC is waiting. ${WHY} ${AUTOMATIC}`;

describe("waitingStatus", () => {
  it("says nothing while no deposit has waited, and that none waits once the last has gone", () => {
    expect(waitingStatus(EMPTY_VIEW, null)).toBe("");
    expect(waitingStatus(view([]), null)).toBe("");
    expect(waitingStatus(view([], { hadRows: true }), null)).toBe("None of your deposits is waiting for the eligibility check.");
  });

  it("says none of those checked waits, with what was not checked, when the list left some", () => {
    expect(waitingStatus(view([], { hadRows: true, truncated: true, retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }), null)).toBe("None of the deposits checked here is waiting for the eligibility check. Only your most recent deposits are checked here, so an older deposit that is still waiting or held may not be shown.");
  });

  it("says that none waits of the deposits made in the window the server's history covers, when it begins anywhere", () => {
    expect(waitingStatus(view([], { hadRows: true, retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }), null)).toBe("None of your deposits made since 2026-11-03 04:00 UTC is waiting for the eligibility check.");
    // A start within a minute is named at the next minute, so the sentence claims no time the history does not hold.
    expect(waitingStatus(view([], { hadRows: true, retainedFromMs: Date.UTC(2026, 10, 3, 4, 0, 45) }), null)).toBe("None of your deposits made since 2026-11-03 04:01 UTC is waiting for the eligibility check.");
  });

  it("says each deposit's amount, state and what releases it, and whether that may be out of date", () => {
    expect(waitingStatus(view([row("0xa:1", 5)]), null)).toBe(SAID);
    expect(waitingStatus(view([row("0xa:1", 5)], { stale: true }), null)).toBe(`${SAID} ${STALE_STATUS}`);
    expect(waitingStatus(view([row("0xa:1", 5, { held: true, reason: "payer_sanctioned" })]), null)).toBe("Your deposit of 250 USDC is held. This deposit is held and will not be credited, because the eligibility check identified the address that paid it as subject to sanctions.");
    expect(waitingStatus(view([row("0xc:0", 7, { amount: "1000" })]), null)).toBe(`Your deposit of 1,000 USDC is waiting. ${WHY} ${AUTOMATIC}`);
  });

  it("says nothing could be checked when a read fails with no deposit known, and the state again once one succeeds", () => {
    expect(waitingStatus({ ...EMPTY_VIEW, stale: true }, null)).toBe(UNCHECKED_STATUS);
    expect(waitingStatus(view([row("0xa:1", 5)]), null)).toBe(SAID);
  });

  it("follows the declaration, so a declaration that changes what releases a deposit changes what is said", () => {
    const required = view([row("0xa:1", 5, { reason: "eligibility_required" })]);
    expect(waitingStatus(required, null)).toBe("Your deposit of 250 USDC is waiting. This deposit is waiting because your eligibility has not yet been declared. The deposit will be credited as soon as you sign the eligibility declaration in the account setup.");
    expect(waitingStatus(required, true)).toBe(`Your deposit of 250 USDC is waiting. This deposit was waiting for your eligibility declaration, which has now been recorded. ${AUTOMATIC}`);
    // The reason's words stay; what releases the deposit changes.
    expect(waitingStatus(view([row("0xa:1", 5)]), false)).toBe(`Your deposit of 250 USDC is waiting. ${WHY} The deposit will be credited only once you sign the eligibility declaration in the account setup.`);
    expect(waitingStatus(view([row("0xa:1", 5)]), true)).toBe(SAID);
  });
});

describe("the list's window", () => {
  it("names where the server's history begins in the heading, and no window while it holds the whole of it", () => {
    expect(waitingHeading(view([row("0xa:1", 5)], { retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }))).toBe("Deposits not yet credited since 2026-11-03 04:00 UTC");
    expect(waitingHeading(view([row("0xa:1", 5)]))).toBe("Deposits not yet credited");
    expect(waitingHeading(view([row("0xa:1", 5)], { retainedFromMs: Date.UTC(2026, 10, 3, 4, 0, 0, 1) }))).toBe("Deposits not yet credited since 2026-11-03 04:01 UTC");
  });

  it("keeps a separate line only for older deposits a load left unchecked, never for where the history begins", () => {
    expect(coverageNote(view([], { truncated: true, retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }))).toBe("Only your most recent deposits are checked here, so an older deposit that is still waiting or held may not be shown.");
    expect(coverageNote(view([], { retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }))).toBeNull();
    expect(coverageNote(view([]))).toBeNull();
  });

  it("says nothing of the window for an account that has had no deposit waiting", () => {
    expect(waitingStatus(view([], { retainedFromMs: Date.UTC(2026, 10, 3, 4, 0) }), null)).toBe("");
  });
});
