/**
 * The Funding page's read of the deposits its eligibility check keeps from being credited (monkey-trading/console#582): the
 * wallet's own account's `deposit_pending` and `deposit_held` events, read apart from the activity's newest events, and
 * each deposit they last left waiting or held confirmed by its access route. A deposit whose route no longer holds it has
 * been credited or has moved on; one whose route could not be read keeps what its newest event says, marked unconfirmed.
 */

import type { AccessDepositWire, HeldDepositWire } from "./engine/access-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import { confirmed, waitText, waitingDeposits, type WaitingDeposit } from "./deposit-wait";

/** The reads this needs of the client. */
export interface WaitingReads {
  history(address: string, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage>;
  pendingDeposit(chainRef: string): Promise<AccessDepositWire | null>;
  heldDeposit(chainRef: string): Promise<HeldDepositWire | null>;
}

/** What one read carries to the next: the deposits it confirmed, and where each kind's scan of older events resumes. */
export interface WaitingCarry {
  known: WaitingDeposit[];
  resume: Partial<Record<ScreeningKind, string>>;
}

/** The deposits that wait or are held, whether any could not be confirmed by its route, and what the next read carries. */
export interface WaitingRead {
  deposits: WaitingDeposit[];
  unconfirmed: boolean;
  carry: WaitingCarry;
}

type ScreeningKind = "deposit_pending" | "deposit_held";

/** What the first read carries: nothing known and no older scan under way. */
export const FIRST_READ: WaitingCarry = { known: [], resume: {} };

/** Events a page of one kind holds, and the most pages read of each kind: a bound far above the deposits an account makes. */
const PAGE = 100;
const MAX_PAGES = 5;

/**
 * Up to the bound of `kind`'s events in `account`'s history, newest first, from `before` (the newest without it), and where
 * the scan resumes, or undefined once it has reached the oldest.
 */
async function eventsOf(reads: WaitingReads, account: string, kind: ScreeningKind, before?: string): Promise<{ events: HistoryEvent[]; resume?: string }> {
  const events: HistoryEvent[] = [];
  let next = before;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await reads.history(account, { kind, limit: PAGE, ...(next === undefined ? {} : { before: next }) });
    events.push(...read.events);
    if (read.next === null) return { events };
    next = read.next;
  }
  return { events, resume: next };
}

/** `<seq>:<index>` as a pair to order by, newest first. */
const order = (cursor: string): [number, number] => {
  const [seq = 0, index = 0] = cursor.split(":").map(Number);
  return [seq, index];
};

/** Newest first: a later command, or a later event in one command, comes first. */
function newestFirst(a: HistoryEvent, b: HistoryEvent): number {
  const [[seqA, indexA], [seqB, indexB]] = [order(a.cursor), order(b.cursor)];
  return seqB - seqA || indexB - indexA;
}

/** `kind`'s newest events, and, while an older scan is under way, the next bounded stretch of it, with where it resumes. */
async function scan(reads: WaitingReads, account: string, kind: ScreeningKind, resume: string | undefined) {
  const newest = await eventsOf(reads, account, kind);
  // The scan of older events starts where the newest stretch ends, and goes on a stretch a read until it reaches the oldest.
  const older = newest.resume === undefined ? { events: [] } : await eventsOf(reads, account, kind, resume ?? newest.resume);
  return { events: [...newest.events, ...older.events], resume: newest.resume === undefined ? undefined : older.resume };
}

/**
 * The deposits `account`'s screening events last left waiting or held, each confirmed by its route, with those an earlier
 * read found further back still confirmed. A failed history read rejects, so the caller keeps what it last showed.
 */
export async function readWaiting(reads: WaitingReads, account: string, carry: WaitingCarry): Promise<WaitingRead> {
  const [pending, held] = await Promise.all([scan(reads, account, "deposit_pending", carry.resume.deposit_pending), scan(reads, account, "deposit_held", carry.resume.deposit_held)]);
  const found = waitingDeposits([...pending.events, ...held.events].sort(newestFirst));
  const seen = new Set(found.map((deposit) => deposit.chainRef));
  const candidates = [...found, ...carry.known.filter((deposit) => !seen.has(deposit.chainRef))];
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
  if (pending.resume !== undefined) resume.deposit_pending = pending.resume;
  if (held.resume !== undefined) resume.deposit_held = held.resume;
  return { deposits, unconfirmed: routes.some((route) => route.status === "rejected"), carry: { known: deposits, resume } };
}

/** The deposits' state as it is announced: each one's reference, whether it is held and why, and whether it is confirmed. */
const stateOf = (deposits: readonly WaitingDeposit[], unconfirmed: boolean): string => `${deposits.map((d) => `${d.chainRef}:${d.held}:${d.reason}`).join(",")}|${unconfirmed}`;

/**
 * What a polite status region announces when the deposits go from `previous` to `next`: each deposit's state in a sentence
 * once anything about them changes, that none waits once the last has gone, and nothing for a first read that finds none or
 * a read that changes nothing (null keeps the text announced before).
 */
export function waitingAnnouncement(previous: { deposits: readonly WaitingDeposit[]; unconfirmed: boolean } | null, next: { deposits: readonly WaitingDeposit[]; unconfirmed: boolean }): string | null {
  if (previous !== null && stateOf(previous.deposits, previous.unconfirmed) === stateOf(next.deposits, next.unconfirmed)) return null;
  if (next.deposits.length === 0) return previous === null || previous.deposits.length === 0 ? null : "None of your deposits is waiting for the eligibility check any more.";
  const lines = next.deposits.map((deposit) => waitText(deposit.held, deposit.reason).why);
  return [...lines, ...(next.unconfirmed ? [STALE_STATUS] : [])].join(" ");
}

/** What the list says when the latest status could not be read. */
export const STALE_STATUS = "The status of these deposits could not be refreshed, so it may be out of date. The page will try again automatically.";
/** What the page says when no deposit could be checked at all. */
export const UNCHECKED_STATUS = "The status of your deposits could not be checked, so a deposit that is not yet credited may not be listed here. The page will try again automatically.";
