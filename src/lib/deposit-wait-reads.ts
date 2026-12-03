/**
 * The Funding page's read of the deposits its eligibility check keeps from being credited (monkey-trading/console#582): the
 * wallet's own account's `deposit_pending` and `deposit_held` events, read apart from the activity's newest events, and
 * each deposit they last left waiting or held confirmed by its access route. A deposit whose route no longer holds it has
 * been credited or has moved on; one whose route could not be read keeps what its newest event says, marked unconfirmed.
 */

import type { AccessDepositWire, HeldDepositWire } from "./engine/access-types";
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

/**
 * What one read carries to the next: the deposits it confirmed, where each kind's scan of older events resumes, and the
 * kinds whose scan has reached their oldest event at least once.
 */
export interface WaitingCarry {
  known: WaitingDeposit[];
  resume: Partial<Record<ScreeningKind, string>>;
  reached: Partial<Record<ScreeningKind, true>>;
}

/** The deposits that wait or are held, whether any could not be confirmed by its route, and what the next read carries. */
export interface WaitingRead {
  deposits: WaitingDeposit[];
  unconfirmed: boolean;
  /** Whether every kind's events have been read to the oldest the server holds, so no deposit can be missing but by age. */
  complete: boolean;
  carry: WaitingCarry;
  /** From when the server's history of the account begins, or null while it holds the whole of it. */
  retainedFromMs: number | null;
}

type ScreeningKind = "deposit_pending" | "deposit_held";

/** What the first read carries: nothing known and no older scan under way. */
export const FIRST_READ: WaitingCarry = { known: [], resume: {}, reached: {} };

/** Events a page of one kind holds, and the most pages read of each kind: a bound far above the deposits an account makes. */
const PAGE = 100;
const MAX_PAGES = 5;

/**
 * Up to the bound of `kind`'s events in `account`'s history, newest first, from `before` (the newest without it), and where
 * the scan resumes, or undefined once it has reached the oldest.
 */
async function eventsOf(reads: WaitingReads, account: string, kind: ScreeningKind, before?: string): Promise<{ events: HistoryEvent[]; resume?: string; retainedFromMs: number | null }> {
  const events: HistoryEvent[] = [];
  let next = before;
  let retainedFromMs: number | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await reads.history(account, { kind, limit: PAGE, ...(next === undefined ? {} : { before: next }) });
    events.push(...read.events);
    retainedFromMs = read.retained_from_ms;
    if (read.next === null) return { events, retainedFromMs };
    next = read.next;
  }
  return { events, resume: next, retainedFromMs };
}

/** `<seq>:<index>` as a pair to order by, newest first. */
const order = (cursor: string): [number, number] => {
  const [seq = 0, index = 0] = cursor.split(":").map(Number);
  return [seq, index];
};

/** Whether cursor `a` sits later in the log than `b`. */
function newerCursor(a: string, b: string): boolean {
  const [[seqA, indexA], [seqB, indexB]] = [order(a), order(b)];
  return seqA > seqB || (seqA === seqB && indexA > indexB);
}

/** Newest first: a later command, or a later event in one command, comes first. */
function newestFirst(a: HistoryEvent, b: HistoryEvent): number {
  return newerCursor(a.cursor, b.cursor) ? -1 : newerCursor(b.cursor, a.cursor) ? 1 : 0;
}

/** `kind`'s newest events, and, while an older scan is under way, the next bounded stretch of it, with where it resumes. */
async function scan(reads: WaitingReads, account: string, kind: ScreeningKind, resume: string | undefined) {
  const newest = await eventsOf(reads, account, kind);
  // The scan of older events starts where the newest stretch ends, and goes on a stretch a read until it reaches the oldest.
  const older = newest.resume === undefined ? { events: [], resume: undefined } : await eventsOf(reads, account, kind, resume ?? newest.resume);
  return { events: [...newest.events, ...older.events], resume: older.resume, retainedFromMs: newest.retainedFromMs };
}

/**
 * The deposits `account`'s screening events last left waiting or held, each confirmed by its route, with those an earlier
 * read found further back still confirmed. A failed history read rejects, so the caller keeps what it last showed.
 */
export async function readWaiting(reads: WaitingReads, account: string, carry: WaitingCarry): Promise<WaitingRead> {
  const [pending, held] = await Promise.all([scan(reads, account, "deposit_pending", carry.resume.deposit_pending), scan(reads, account, "deposit_held", carry.resume.deposit_held)]);
  // What this read found and what earlier reads kept, merged by reference: the newer event of a deposit wins, newest first.
  const merged = new Map<string, WaitingDeposit>();
  for (const deposit of [...waitingDeposits([...pending.events, ...held.events].sort(newestFirst)), ...carry.known]) {
    const kept = merged.get(deposit.chainRef);
    if (kept === undefined || newerCursor(deposit.cursor, kept.cursor)) merged.set(deposit.chainRef, deposit);
  }
  const candidates = [...merged.values()].sort((a, b) => (newerCursor(a.cursor, b.cursor) ? -1 : newerCursor(b.cursor, a.cursor) ? 1 : 0));
  const routes = await Promise.allSettled(
    candidates.map((deposit) =>
      deposit.held
        ? reads.heldDeposit(deposit.chainRef).then((hold) => confirmed(deposit, hold === null ? null : { held: true, reason: hold.reason }))
        : reads.pendingDeposit(deposit.chainRef).then((waiting) => confirmed(deposit, waiting === null ? null : { held: false })),
    ),
  );
  const deposits = candidates.flatMap((deposit, index) => {
    const route = routes[index];
    if (route === undefined || route.status === "rejected") return [deposit];
    return route.value === null ? [] : [route.value];
  });
  const resume: WaitingCarry["resume"] = {};
  const reached: WaitingCarry["reached"] = { ...carry.reached };
  if (pending.resume !== undefined) resume.deposit_pending = pending.resume;
  else reached.deposit_pending = true;
  if (held.resume !== undefined) resume.deposit_held = held.resume;
  else reached.deposit_held = true;
  const bounds = [pending.retainedFromMs, held.retainedFromMs].filter((ms) => ms !== null);
  return {
    deposits,
    unconfirmed: routes.some((route) => route.status === "rejected"),
    complete: reached.deposit_pending === true && reached.deposit_held === true,
    carry: { known: deposits, resume, reached },
    retainedFromMs: bounds.length === 0 ? null : Math.max(...bounds),
  };
}

/** What the region and the list are built from: the deposits, whether any is unconfirmed, and whether the scan is complete. */
type Waiting = Pick<WaitingRead, "deposits" | "unconfirmed" | "complete">;

/** The deposits' state as it is announced: each one's reference, whether it is held and why, and whether it is confirmed and complete. */
const stateOf = (waiting: Waiting): string => `${waiting.deposits.map((d) => `${d.chainRef}:${d.held}:${d.reason}`).join(",")}|${waiting.unconfirmed}|${waiting.complete}`;

/** Each deposit's amount and state in sentences, then whether that is unconfirmed or older events are still being read; null for none. */
function described(waiting: Waiting, declared: boolean | null): string | null {
  const lines = waiting.deposits.map((deposit) => `Your deposit of ${usdcOf(deposit.amount)} is ${deposit.held ? "held" : "waiting"}. ${waitText(deposit.held, deposit.reason, declared).why}`);
  if (waiting.unconfirmed) lines.push(STALE_STATUS);
  if (!waiting.complete) lines.push(SCANNING_STATUS);
  return lines.length === 0 ? null : lines.join(" ");
}

/** What the region says once the last waiting deposit has gone, or an empty list's scan has reached the oldest events. */
const NONE_WAITING = "None of your deposits is waiting for the eligibility check.";

/**
 * What a polite status region announces when the deposits go from `previous` to `next`: each deposit's amount and state in
 * sentences once anything about them changes, that none waits once the last has gone, and nothing for a first read that
 * finds none or a read that changes nothing (null keeps the text announced before). Two deposits of one amount held or
 * waiting for one reason read alike, as they do in the list.
 */
export function waitingAnnouncement(previous: Waiting | null, next: Waiting, declared: boolean | null = null): string | null {
  if (previous !== null && stateOf(previous) === stateOf(next)) return null;
  return described(next, declared) ?? (previous === null || (previous.deposits.length === 0 && previous.complete && !previous.unconfirmed) ? null : NONE_WAITING);
}

/** What the list shows and has announced: the last read that succeeded, whether the latest failed, the region's text, and the declaration it was worded for. */
export interface WaitingShown {
  read: WaitingRead | null;
  failed: boolean;
  announced: string;
  declared: boolean | null;
}

/**
 * What the list shows after a read that found `next`, or failed (null), given what it showed before and whether the account
 * has declared now: a failure keeps the deposits and is announced once, the first success after it announces the deposits'
 * state afresh, and so does a read after the declaration has changed the words.
 */
export function afterRead(previous: WaitingShown | null, next: WaitingRead | null, declared: boolean | null = null): WaitingShown {
  if (next === null) {
    const failure = (previous?.read?.deposits.length ?? 0) > 0 ? STALE_STATUS : UNCHECKED_STATUS;
    return { read: previous?.read ?? null, failed: true, announced: previous?.failed === true ? previous.announced : failure, declared: previous?.declared ?? declared };
  }
  if (previous?.failed === true) return { read: next, failed: false, announced: described(next, declared) ?? "Your deposits have been checked again, and none is waiting for the eligibility check.", declared };
  const changed = waitingAnnouncement(previous?.read ?? null, next, declared);
  const reworded = previous !== null && previous.declared !== declared ? described(next, declared) : null;
  return { read: next, failed: false, announced: changed ?? reworded ?? previous?.announced ?? "", declared };
}

/** A deposit's USD amount as the list shows it. */
function usdcOf(amount: string): string {
  const fixed = parseFixed(amount);
  return fixed === null ? "an amount that cannot be shown" : formatUsdc(fixed);
}

/** The line that says from when deposits are checked, since one older than the server's history may be waiting or held unseen. */
export function retentionNote(retainedFromMs: number): string {
  return `Deposits made before ${historyStart(retainedFromMs)} are not checked here, so one of them that is still waiting or held would not be shown.`;
}

/** What the list says when the latest status could not be read. */
export const STALE_STATUS = "The status of these deposits could not be refreshed, so it may be out of date. The page will try again automatically.";
/** What the list and the region say while older screening events are still being read, a stretch each read. */
export const SCANNING_STATUS = "Your older deposits are still being checked, so a deposit that is not yet credited may not be listed yet.";
/** What the page says when no deposit could be checked at all. */
export const UNCHECKED_STATUS = "The status of your deposits could not be checked, so a deposit that is not yet credited may not be listed here. The page will try again automatically.";
