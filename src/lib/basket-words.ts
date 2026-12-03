/** What the basket says of a multi-leg order, from the request that named its markets and the events that answered it. */

import type { MultiPreviewWire } from "./engine/multi-types";
import type { EngineEvent, MarketId, Side } from "./engine/types";
import { fixedFromWire, formatFixedPlaces } from "./fixed";
import { describeReject } from "./messages";

const SIDE: Record<Side, [string, string]> = { buy: ["buy", "bought"], sell: ["sell", "sold"] };
const ordinal = (index: number): string => ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][index] ?? `number ${index + 1}`;

/** The legs as they read in a sentence, such as "buy 0.5 BTC-USD and sell 10 ETH-USD". */
export function describeLegs(legs: readonly { market: MarketId; side: Side; qty: string }[], symbolOf: (id: MarketId) => string, past = false): string {
  const parts = legs.map((leg) => `${SIDE[leg.side][past ? 1 : 0]} ${formatFixedPlaces(fixedFromWire(leg.qty), 6).replace(/\.?0+$/, "")} ${symbolOf(leg.market)}`);
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Why a basket would be (`before`, in a preview) or was refused, naming the leg when the engine does. */
export function describeBasketRefusal(refused: { leg: number | null; reason: Parameters<typeof describeReject>[0] }, legs: readonly { market: MarketId }[], symbolOf: (id: MarketId) => string, before = false): string {
  const reason = describeReject(refused.reason);
  const verb = before ? "would be refused" : "was not accepted";
  const leg = refused.leg === null ? undefined : legs[refused.leg];
  const where = leg === undefined ? "The order" : `The ${ordinal(refused.leg ?? 0)} leg, in ${symbolOf(leg.market)},`;
  return `${where} ${verb}. ${reason}${before ? "" : " Nothing was traded."}`;
}

/** What a preview says about the order before it is sent: its refusal in words, or null when it would run. */
export const describePreviewRefusal = (preview: MultiPreviewWire, legs: readonly { market: MarketId }[], symbolOf: (id: MarketId) => string): string | null =>
  preview.refused === null ? null : describeBasketRefusal(preview.refused, legs, symbolOf, true);

/** The sentence for a basket that filled: each leg's side, size and market from its fill. */
export function describeFilled(events: readonly EngineEvent[], symbolOf: (id: MarketId) => string): string | null {
  const accepted = events.find((event) => event.type === "multi_order_accepted");
  if (accepted === undefined || accepted.type !== "multi_order_accepted") return null;
  const ids = new Set(accepted.legs.map(([, id]) => id));
  const fills = events.flatMap((event) => (event.type === "fill" && ids.has(event.order_id) ? [event] : []));
  return fills.length === 0 ? null : `Your order filled: you ${describeLegs(fills, symbolOf, true)}.`;
}
