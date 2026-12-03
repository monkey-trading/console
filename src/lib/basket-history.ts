/** The history list with each basket order's fills gathered under it (from V101): the engine's `group` is the command's seq, and its `legs` name the fills by order id. */

import type { EngineEvent, MarketId, Side } from "./engine/types";
import { describeLegs } from "./basket-words";
import { fixedFromWire } from "./fixed";
import { describeEvent } from "./messages";

/** A leg that closes what a basket's fill opened: the other side, the same size. */
export interface ClosingLeg {
  market: MarketId;
  side: Side;
  qty: string;
}

export interface HistoryRow<E> {
  entry: E;
  text: string;
  /** The legs of a basket order that filled, which one order can close together; null for every other row. */
  closes: ClosingLeg[] | null;
}

/** Each entry's line, in the order given, a multi-leg order's fills folded into its own line. */
export function historyRows<E extends EngineEvent>(history: readonly E[], symbolOf: (id: MarketId) => string): HistoryRow<E>[] {
  const taken = new Set<E>();
  const rows = new Map<E, HistoryRow<E>>();
  for (const entry of history) {
    if (entry.type !== "multi_order_accepted") continue;
    const ids = new Set(entry.legs.map(([, id]) => id));
    const fills = history.filter((other) => other.type === "fill" && other.account === entry.account && ids.has(other.order_id) && !taken.has(other));
    if (fills.length === 0) continue;
    for (const fill of fills) taken.add(fill);
    // In the order's own leg order, whichever order the list holds them in.
    const filled = entry.legs.flatMap(([, id]) => fills.flatMap((fill) => (fill.type === "fill" && fill.order_id === id ? [{ market: fill.market, side: fill.side, qty: fill.qty }] : [])));
    rows.set(entry, { entry, text: `Multi-leg order filled: you ${describeLegs(filled, symbolOf, true)}.`, closes: filled.map((leg) => ({ ...leg, side: leg.side === "buy" ? "sell" : "buy" })) });
  }
  return history.flatMap((entry) => {
    if (taken.has(entry)) return [];
    const row = rows.get(entry);
    if (row !== undefined) return [row];
    const text = describeEvent(entry, symbolOf);
    return text === null ? [] : [{ entry, text, closes: null }];
  });
}

/** The part of the account a closing order is checked against: each position's signed size by market. */
export type HeldSizes = ReadonlyMap<MarketId, bigint>;

export const LARGER_NOW = "The positions in this order's markets are larger than the order made them, as after a share split or later trades, so close them from the positions list.";

/**
 * Why the order's legs cannot be closed together from the positions held now, or null. A fill's size says what the order added, not what a
 * share split since has made of it, and a split can leave no trace in the history (an exact ratio rounds nothing off). So the action is
 * offered only while no position the order made is larger now than the order made it: closing the fill's size then takes all of it, or
 * all that is left, never part.
 */
export function closeProblem(closes: readonly ClosingLeg[], held: HeldSizes): string | null {
  for (const leg of closes) {
    const size = fixedFromWire(leg.qty);
    const now = held.get(leg.market) ?? 0n;
    // The leg closes a long by selling and a short by buying, so the position it closes has the sign of what it sells.
    const same = leg.side === "sell" ? now > 0n : now < 0n;
    if (same && (now < 0n ? -now : now) > size) return LARGER_NOW;
  }
  return null;
}
