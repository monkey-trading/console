/** The history list with each basket order's fills gathered under it (from V101): the engine's `group` is the command's seq, and its `legs` name the fills by order id. */

import type { EngineEvent, MarketId, Side } from "./engine/types";
import { describeLegs } from "./basket-words";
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
