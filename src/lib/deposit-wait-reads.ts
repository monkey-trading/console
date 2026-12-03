/**
 * The Funding page's read of the deposits its eligibility check keeps from being credited (monkey-trading/console#582): the
 * wallet's own account's `deposit_pending` and `deposit_held` events, read apart from the activity's newest events, and
 * each deposit they last left waiting or held confirmed by its access route. A deposit whose route no longer holds it has
 * been credited or has moved on; one whose route could not be read keeps what its newest event says, marked unconfirmed.
 */

import type { AccessDepositWire, HeldDepositWire } from "./engine/access-types";
import type { HistoryEvent, HistoryPage } from "./engine/types";
import { confirmed, waitingDeposits, type WaitingDeposit } from "./deposit-wait";

/** The reads this needs of the client. */
export interface WaitingReads {
  history(address: string, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage>;
  pendingDeposit(chainRef: string): Promise<AccessDepositWire | null>;
  heldDeposit(chainRef: string): Promise<HeldDepositWire | null>;
}

/** The deposits that wait or are held, and whether any of them could not be confirmed by its route. */
export interface WaitingRead {
  deposits: WaitingDeposit[];
  unconfirmed: boolean;
}

/** Events a page of one kind holds, and the most pages read of each kind: a bound far above the deposits an account makes. */
const PAGE = 100;
const MAX_PAGES = 5;

/** `kind`'s events in `account`'s history, newest first, page by page up to the bound. */
async function eventsOf(reads: WaitingReads, account: string, kind: "deposit_pending" | "deposit_held"): Promise<HistoryEvent[]> {
  const events: HistoryEvent[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await reads.history(account, { kind, limit: PAGE, ...(before === undefined ? {} : { before }) });
    events.push(...read.events);
    if (read.next === null) break;
    before = read.next;
  }
  return events;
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

/**
 * The deposits `account`'s screening events last left waiting or held, each confirmed by its route. A failed history read
 * rejects, so the caller keeps what it last showed.
 */
export async function readWaiting(reads: WaitingReads, account: string): Promise<WaitingRead> {
  const [pending, held] = await Promise.all([eventsOf(reads, account, "deposit_pending"), eventsOf(reads, account, "deposit_held")]);
  const candidates = waitingDeposits([...pending, ...held].sort(newestFirst));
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
  return { deposits, unconfirmed: routes.some((route) => route.status === "rejected") };
}

/** What a polite status region says of the deposits, so a change is announced once; nothing while none waits. */
export function waitingSummary(deposits: readonly WaitingDeposit[]): string {
  const held = deposits.filter((deposit) => deposit.held).length;
  const waiting = deposits.length - held;
  const parts = [waiting > 0 ? `${waiting === 1 ? "One deposit is" : `${waiting} deposits are`} waiting for the eligibility check` : null, held > 0 ? `${held === 1 ? "one deposit is" : `${held} deposits are`} held` : null].filter((part) => part !== null);
  if (parts.length === 0) return "";
  const text = parts.join(", and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** What the list says when the latest status could not be read. */
export const STALE_STATUS = "The status of these deposits could not be refreshed, so it may be out of date. The page will try again automatically.";
