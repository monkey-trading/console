/**
 * The Funding page's list of the deposits its eligibility check keeps from being credited (monkey-trading/console#582), on
 * one model: the list is loaded when the page opens and when the stream comes back, each time again a short while later,
 * from the wallet's own account's `deposit_pending` and `deposit_held` events and the rows it shows, each decided by its
 * access route; in between it changes only on the account's events: a waiting or held event sets its deposit's row, and a
 * credit makes the rows' routes be read again. A read that fails is tried again by loading the list afresh, backing off.
 * The history only finds deposits, since its index trails the stream; the routes, read from the server's current state,
 * decide them.
 */

import type { AccessDepositWire, AccessReject, HeldDepositWire } from "./engine/access-types";
import type { FeedStatus } from "./engine/attestation";
import type { EngineEvent } from "./engine/event-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import { confirmed, waitText, waitingDeposits, type WaitingDeposit } from "./deposit-wait";
import { parseFixed } from "./fixed";
import { historyStart } from "./store/history-begins";
import { formatUsdc } from "./vault";

/** The reads this needs of the client. */
export interface WaitingReads {
  history(address: string, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage>;
  pendingDeposit(chainRef: string): Promise<AccessDepositWire | null>;
  heldDeposit(chainRef: string): Promise<HeldDepositWire | null>;
}

/** What the list shows: its rows newest first, what the last read could not confirm, and how far back it looked. */
export interface WaitingView {
  rows: WaitingDeposit[];
  /** Whether a load has succeeded, so the rows say what the server holds and not only what is known so far. */
  loaded: boolean;
  /** Whether the last load or reading of the routes failed in part or whole, so the rows may be out of date. */
  stale: boolean;
  /** Whether a load is owed, after a read that failed in part or whole: only a load that succeeds in full settles it. */
  reload: boolean;
  /** Whether the list has shown a deposit since the page opened, so its emptying is announced. */
  hadRows: boolean;
  /** Whether older deposits were left unchecked: more screening events than a load reads, or more deposits than it checks. */
  truncated: boolean;
  /** From when the server's history of the account begins, or null while it holds the whole of it. */
  retainedFromMs: number | null;
}

/** What the list shows before anything was read. */
export const EMPTY_VIEW: WaitingView = { rows: [], loaded: false, stale: false, reload: false, hadRows: false, truncated: false, retainedFromMs: null };

/** The list after a read that failed outright: what it showed, said to be possibly out of date, with a load owed. */
export const failedRead = (view: WaitingView): WaitingView => ({ ...view, stale: true, reload: true });

type ScreeningKind = "deposit_pending" | "deposit_held";

/** Events a page of one kind holds, and the most pages a load reads of each kind: far above the screened deposits an account makes. */
const PAGE = 100;
const PAGES = 3;
/** The most deposits a load checks, newest first, and how many routes are read at once: well within the server's limit for one client. */
const CHECKS = 20;
const AT_ONCE = 4;

/**
 * `deposit` as its routes read now: still waiting, held (a waiting deposit the pending route no longer holds may have been
 * held since, which the hold route then holds), or null once neither holds it, as credited; rejects when a route cannot be read.
 */
async function check(reads: WaitingReads, deposit: WaitingDeposit): Promise<WaitingDeposit | null> {
  if (!deposit.held && (await reads.pendingDeposit(deposit.chainRef)) !== null) return confirmed(deposit, { held: false });
  const hold = await reads.heldDeposit(deposit.chainRef);
  return confirmed({ ...deposit, held: true }, hold === null ? null : { held: true, reason: hold.reason });
}

/** Each of `deposits` as its route reads now, `AT_ONCE` at a time; a route that cannot be read keeps the deposit, and says so. */
async function checkAll(reads: WaitingReads, deposits: readonly WaitingDeposit[]): Promise<{ rows: WaitingDeposit[]; stale: boolean }> {
  const settled: PromiseSettledResult<WaitingDeposit | null>[] = [];
  for (let at = 0; at < deposits.length; at += AT_ONCE) settled.push(...(await Promise.allSettled(deposits.slice(at, at + AT_ONCE).map((deposit) => check(reads, deposit)))));
  const rows = deposits.flatMap((deposit, index) => {
    const route = settled[index];
    if (route === undefined || route.status === "rejected") return [deposit];
    return route.value === null ? [] : [route.value];
  });
  return { rows, stale: settled.some((route) => route.status === "rejected") };
}

/** `kind`'s newest events in `account`'s history, up to `PAGES` pages, whether older ones were left, and where the history begins. */
async function screeningEvents(reads: WaitingReads, account: string, kind: ScreeningKind) {
  const events: HistoryEvent[] = [];
  let before: string | undefined;
  let retainedFromMs: number | null = null;
  for (let page = 0; page < PAGES; page++) {
    const read = await reads.history(account, { kind, limit: PAGE, ...(before === undefined ? {} : { before }) });
    events.push(...read.events);
    retainedFromMs = read.retained_from_ms;
    if (read.next === null) return { events, more: false, retainedFromMs };
    before = read.next;
  }
  return { events, more: true, retainedFromMs };
}

/** `<seq>:<index>` as a pair to order by. */
const order = (cursor: string): [number, number] => {
  const [seq = 0, index = 0] = cursor.split(":").map(Number);
  return [seq, index];
};

/** Newest first by cursor: a later command, or a later event in one command, comes first. */
function newestFirst(a: { cursor: string }, b: { cursor: string }): number {
  const [[seqA, indexA], [seqB, indexB]] = [order(a.cursor), order(b.cursor)];
  return seqB - seqA || indexB - indexA;
}

/**
 * The list as the server holds it now: the rows shown, which the history may not hold yet, and the newest deposits the
 * account's screening events last left waiting or held, up to `CHECKS` in all, each decided by its routes. A failed history
 * read rejects, so the caller keeps what it showed and tries again.
 */
export async function loadWaiting(reads: WaitingReads, account: string, before: WaitingView): Promise<WaitingView> {
  const [pending, held] = await Promise.all([screeningEvents(reads, account, "deposit_pending"), screeningEvents(reads, account, "deposit_held")]);
  const shown = new Set(before.rows.map((row) => row.chainRef));
  // Each deposit's newest event, the history's or the row's, the rows shown first and then the rest newest first.
  const newest = new Map<string, WaitingDeposit>();
  for (const deposit of [...before.rows, ...waitingDeposits([...pending.events, ...held.events].sort(newestFirst))]) {
    const kept = newest.get(deposit.chainRef);
    if (kept === undefined || newestFirst(deposit, kept) < 0) newest.set(deposit.chainRef, deposit);
  }
  const candidates = [...newest.values()].sort((a, b) => Number(shown.has(b.chainRef)) - Number(shown.has(a.chainRef)) || newestFirst(a, b));
  const { rows, stale } = await checkAll(reads, candidates.slice(0, CHECKS));
  const bounds = [pending.retainedFromMs, held.retainedFromMs].filter((ms) => ms !== null);
  return {
    rows: rows.sort(newestFirst),
    loaded: true,
    stale,
    reload: stale,
    hadRows: before.hadRows || rows.length > 0,
    truncated: pending.more || held.more || candidates.length > CHECKS,
    retainedFromMs: bounds.length === 0 ? null : Math.max(...bounds),
  };
}

/**
 * The list after a credit to the account: each row read again from its routes, or, while a load is owed or none has
 * succeeded, the list loaded afresh, since reading the rows known cannot find those a failed load did not.
 */
export async function afterCredit(reads: WaitingReads, account: string, view: WaitingView): Promise<WaitingView> {
  if (!view.loaded || view.reload) return loadWaiting(reads, account, view);
  const { rows, stale } = await checkAll(reads, view.rows);
  return { ...view, rows, stale, reload: stale };
}

/** Whether `event` sets a row of `account`'s list: a deposit to it waiting or held. */
function screens(account: string, event: EngineEvent): event is Extract<EngineEvent, { type: "deposit_pending" | "deposit_held" }> {
  return (event.type === "deposit_pending" || event.type === "deposit_held") && event.account?.toLowerCase() === account.toLowerCase();
}

/** Whether `events` credit `account`: a deposit credited to it, or a custody receipt for it. */
export function creditsAccount(account: string, events: readonly EngineEvent[]): boolean {
  const mine = account.toLowerCase();
  return events.some((event) => (event.type === "deposited" && event.account.toLowerCase() === mine) || (event.type === "custody_deposit_changed" && event.receipt.beneficiary.kind === "trader" && event.receipt.beneficiary.account.toLowerCase() === mine));
}

/** Whether `events` change `account`'s list: a deposit set waiting or held, or a credit. */
export function concernsWaiting(account: string, events: readonly EngineEvent[]): boolean {
  return events.some((event) => screens(account, event)) || creditsAccount(account, events);
}

/** The list with the rows the waiting and held events of command `seq` set for `account`, each replacing its deposit's row. */
export function withEvents(view: WaitingView, account: string, seq: number, events: readonly EngineEvent[]): WaitingView {
  let rows = view.rows;
  events.forEach((event, index) => {
    if (!screens(account, event)) return;
    const row: WaitingDeposit = { chainRef: event.chain_ref, cursor: `${seq}:${index}`, amount: event.amount, held: event.type === "deposit_held", reason: event.reason as AccessReject };
    rows = [row, ...rows.filter((kept) => kept.chainRef !== row.chainRef)].sort(newestFirst);
  });
  return rows === view.rows ? view : { ...view, rows, hadRows: true };
}

/**
 * Whether the stream going from `was` to `now` calls for a load: it has come live from a gap, which it resumes past, or on
 * its first connection, which starts at the live end, so events before it are not carried.
 */
export function feedReturned(was: FeedStatus, now: FeedStatus): boolean {
  return now === "live" && (was === "stale" || was === "connecting");
}

/** A deposit's USD amount as the list shows it. */
function usdcOf(amount: string): string {
  const fixed = parseFixed(amount);
  return fixed === null ? "an amount that cannot be shown" : formatUsdc(fixed);
}

/** Where the server's history begins, as the list names its window: rounded up to the minute, so the window never claims time the history does not hold. */
const windowStart = (retainedFromMs: number): string => historyStart(Math.ceil(retainedFromMs / 60_000) * 60_000);

/** The list's heading, naming the window its history covers, from where the server's history begins, when it begins anywhere. */
export function waitingHeading(view: Pick<WaitingView, "retainedFromMs">): string {
  return view.retainedFromMs === null ? "Deposits not yet credited" : `Deposits not yet credited since ${windowStart(view.retainedFromMs)}`;
}

/**
 * What a polite status region says of the list, given whether the account has declared now: each deposit's amount, state
 * and what releases it, and whether that may be out of date; that nothing could be checked; that none waits once the last
 * has gone, of the deposits made in the window the history covers, or of those checked, with what was not; or nothing. The
 * region announces whenever this changes, as the rows, the declaration or a failure change it.
 */
export function waitingStatus(view: WaitingView, declared: boolean | null): string {
  if (view.rows.length === 0) {
    if (view.stale) return UNCHECKED_STATUS;
    if (!view.hadRows) return "";
    const note = coverageNote(view);
    if (note !== null) return `None of the deposits checked here is waiting for the eligibility check. ${note}`;
    return view.retainedFromMs === null ? "None of your deposits is waiting for the eligibility check." : `None of your deposits made since ${windowStart(view.retainedFromMs)} is waiting for the eligibility check.`;
  }
  const lines = view.rows.map((row) => {
    const text = waitText(row.held, row.reason, declared);
    return [`Your deposit of ${usdcOf(row.amount)} is ${row.held ? "held" : "waiting"}.`, text.why, ...(text.action === null ? [] : [text.action])].join(" ");
  });
  return [...lines, ...(view.stale ? [STALE_STATUS] : [])].join(" ");
}

/**
 * The line that says the list left older deposits unchecked, or null when it checked every one its history holds; where the
 * history begins is named by the heading and the region instead.
 */
export function coverageNote(view: Pick<WaitingView, "truncated">): string | null {
  return view.truncated ? "Only your most recent deposits are checked here, so an older deposit that is still waiting or held may not be shown." : null;
}

/** What the list says when the latest status could not be read. */
export const STALE_STATUS = "The status of these deposits could not be refreshed, so it may be out of date. The page will try again automatically.";
/** What the page says when no deposit could be checked at all. */
export const UNCHECKED_STATUS = "The status of your deposits could not be checked, so a deposit that is not yet credited may not be listed here. The page will try again automatically.";
