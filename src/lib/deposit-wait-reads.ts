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
 * What one read carries to the next: the deposits it shows, the references whose route it asked and those it failed to read,
 * the deposits still to be checked, the references whose route answered that it holds nothing (with the newest event it was
 * asked for), where each kind's scan of older events resumes, and the kinds whose scan has reached its oldest event once.
 */
export interface WaitingCarry {
  known: WaitingDeposit[];
  asked: string[];
  failed: string[];
  queue: WaitingDeposit[];
  gone: Record<string, string>;
  resume: Partial<Record<ScreeningKind, string>>;
  reached: Partial<Record<ScreeningKind, true>>;
}

/** The deposits that wait or are held, whether any could not be confirmed by its route, and what the next read carries. */
export interface WaitingRead {
  deposits: WaitingDeposit[];
  unconfirmed: boolean;
  /** Whether every kind's events have been read to the oldest the server holds and each deposit found checked, so none can be missing but by age. */
  complete: boolean;
  carry: WaitingCarry;
  /** From when the server's history of the account begins, or null while it holds the whole of it. */
  retainedFromMs: number | null;
}

type ScreeningKind = "deposit_pending" | "deposit_held";

/** What the first read carries: nothing known and no older scan under way. */
export const FIRST_READ: WaitingCarry = { known: [], asked: [], failed: [], queue: [], gone: {}, resume: {}, reached: {} };

/** Events a page of one kind holds, and the most pages read of each kind: a bound far above the deposits an account makes. */
const PAGE = 100;
const MAX_PAGES = 5;
/** The most routes one read asks, and how many at once: well within the server's limit for one client beside the console's other reads. */
const CHECKS = 20;
const AT_ONCE = 4;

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

/** Newest first by cursor: a later command, or a later event in one command, comes first. */
function newestFirst(a: { cursor: string }, b: { cursor: string }): number {
  return newerCursor(a.cursor, b.cursor) ? -1 : newerCursor(b.cursor, a.cursor) ? 1 : 0;
}

/** `deposit` as its route reads now (null once the route holds nothing under it); rejects when the route cannot be read. */
function check(reads: WaitingReads, deposit: WaitingDeposit): Promise<WaitingDeposit | null> {
  return deposit.held
    ? reads.heldDeposit(deposit.chainRef).then((hold) => confirmed(deposit, hold === null ? null : { held: true, reason: hold.reason }))
    : reads.pendingDeposit(deposit.chainRef).then((waiting) => confirmed(deposit, waiting === null ? null : { held: false }));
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
 * read found further back still confirmed. A route that held nothing is not asked again until a newer event of its deposit;
 * a read asks at most `CHECKS` routes, those that failed first, then those shown but not asked last read, then those never
 * checked, then the rest, each newest first, and leaves the rest to the next read, still shown if shown before, so every
 * deposit is checked in turn. A failed history read rejects, so the caller keeps what it last showed.
 */
export async function readWaiting(reads: WaitingReads, account: string, carry: WaitingCarry): Promise<WaitingRead> {
  const [pending, held] = await Promise.all([scan(reads, account, "deposit_pending", carry.resume.deposit_pending), scan(reads, account, "deposit_held", carry.resume.deposit_held)]);
  // What this read found and what earlier reads kept, merged by reference: the newer event of a deposit wins.
  const merged = new Map<string, WaitingDeposit>();
  for (const deposit of [...waitingDeposits([...pending.events, ...held.events].sort(newestFirst)), ...carry.known, ...carry.queue]) {
    const gone = carry.gone[deposit.chainRef];
    if (gone !== undefined && !newerCursor(deposit.cursor, gone)) continue;
    const kept = merged.get(deposit.chainRef);
    if (kept === undefined || newerCursor(deposit.cursor, kept.cursor)) merged.set(deposit.chainRef, deposit);
  }
  const [failedBefore, askedBefore, shownBefore] = [new Set(carry.failed), new Set(carry.asked), new Set(carry.known.map((deposit) => deposit.chainRef))];
  const rank = ({ chainRef }: WaitingDeposit) => (failedBefore.has(chainRef) ? 0 : !shownBefore.has(chainRef) ? 2 : askedBefore.has(chainRef) ? 3 : 1);
  const candidates = [...merged.values()].sort((a, b) => rank(a) - rank(b) || newestFirst(a, b));
  const asked = candidates.slice(0, CHECKS);
  const routes: PromiseSettledResult<WaitingDeposit | null>[] = [];
  for (let at = 0; at < asked.length; at += AT_ONCE) routes.push(...(await Promise.allSettled(asked.slice(at, at + AT_ONCE).map((deposit) => check(reads, deposit)))));
  const gone = { ...carry.gone };
  const deposits: WaitingDeposit[] = [];
  const failed: string[] = [];
  asked.forEach((deposit, index) => {
    const route = routes[index];
    if (route === undefined || route.status === "rejected") {
      deposits.push(deposit);
      failed.push(deposit.chainRef);
    } else if (route.value === null) gone[deposit.chainRef] = deposit.cursor;
    else deposits.push(route.value);
  });
  const queue: WaitingDeposit[] = [];
  for (const deposit of candidates.slice(CHECKS)) (shownBefore.has(deposit.chainRef) ? deposits : queue).push(deposit);
  deposits.sort(newestFirst);
  const resume: WaitingCarry["resume"] = {};
  const reached: WaitingCarry["reached"] = { ...carry.reached };
  if (pending.resume !== undefined) resume.deposit_pending = pending.resume;
  else reached.deposit_pending = true;
  if (held.resume !== undefined) resume.deposit_held = held.resume;
  else reached.deposit_held = true;
  const bounds = [pending.retainedFromMs, held.retainedFromMs].filter((ms) => ms !== null);
  return {
    deposits,
    unconfirmed: failed.length > 0,
    complete: reached.deposit_pending === true && reached.deposit_held === true && queue.length === 0,
    carry: { known: deposits, asked: asked.map((deposit) => deposit.chainRef), failed, queue, gone, resume, reached },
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
