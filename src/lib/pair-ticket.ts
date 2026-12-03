/** What the deal ticket makes of a pair of linked orders (from V99) beyond its own checks: its hedge note, the preview it never asks for, whether Place is open and what is listed under it. */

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

/**
 * Whether Place is open and what is listed under it. A pair is open when nothing stops it, whatever the single order's own state, which its unseen
 * fields may hold in a problem (a trigger price not typed); a single order is open when `single` says it is. Both need the ticket ungated and idle.
 */
export function placeVerdict(input: { check: PairCheck | null; pairing: boolean; gate: string | null; busy: boolean; single: { ready: boolean; problems: string[] } }): { canPlace: boolean; listed: string[] } {
  const { check, pairing, gate, busy, single } = input;
  if (!pairing) return { canPlace: gate === null && !busy && single.ready, listed: single.problems };
  return { canPlace: check?.ready === true && gate === null && !busy, listed: pairListed(check) };
}

/** The server's preview of a single market order, built by `request`; a pair sends no such order, so none is asked for while one is chosen. */
export function singleOrderPreview<T>(pairing: boolean, request: () => T | null): T | null {
  return pairing ? null : request();
}

/** What the ticket lists under a pair's Place button: only what stops the pair as a whole, since each field's own problem sits under that field. */
export function pairListed(check: PairCheck | null): string[] {
  return check?.pairProblem == null ? [] : [check.pairProblem];
}
