/** What the deal ticket makes of a pair of linked orders (from V99) beyond its own checks: its hedge note, the preview it never asks for, and whether Place is open. */

import type { MarketId } from "./engine/types";
import type { AccountModel } from "./models";
import type { PairCheck } from "./pair";
import { triggeredNote } from "./ticket-portfolio";

/**
 * The note for a pair on a hedged position: the one a single limit or stop that only reduces it carries, shown when either leg does, since
 * a leg that triggers is executed whatever that does to the margin. Null for a position that earns no credit and for legs that reverse it.
 */
export function pairTriggerNote(account: AccountModel | null, market: MarketId, check: PairCheck): string | null {
  return check.legs.map((leg) => triggeredNote(account, market, { side: leg.side, qty: check.qty, resting: true }, false)).find((note) => note !== null) ?? null;
}

/** The server's preview of the single order, which a pair does not send and so never asks for; `request` builds it while a single order is placed. */
export function previewFor<T>(pairOn: boolean, request: () => T | null): T | null {
  return pairOn ? null : request();
}

/** Whether Place is open for a pair: nothing stops it, the ticket is not gated and no request is in flight, whatever the single order's own problems. */
export function pairPlaceable(check: PairCheck | null, ticket: { gate: string | null; busy: boolean }): boolean {
  return check?.ready === true && ticket.gate === null && !ticket.busy;
}

/** What the ticket lists under a pair's Place button: only what stops the pair as a whole, since each field's own problem sits under that field. */
export function pairListed(check: PairCheck | null): string[] {
  return check?.pairProblem == null ? [] : [check.pairProblem];
}
