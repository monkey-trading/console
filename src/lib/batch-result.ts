/** What a cancel-all or close-all answer says happened, read from the events it returned (engine V44). */

import type { EngineEvent, MarketId, MarketPricing, Reject } from "./engine/types";
import { describeReject } from "./messages";
import { noPriceClose } from "./unpriced";

/**
 * The refusals that can only be of the whole request: its authorisation, its screening, or the
 * protocol version. An entry's own rejection is one a single order gets after those checks
 * (`validate_order` and `execute` in the engine), none of them in this set.
 */
const REQUEST_LEVEL: ReadonlySet<Reject["kind"]> = new Set([
  "batch_unsupported", "missing_signature", "invalid_signature", "invalid_nonce", "expired", "expiry_too_far",
  "session_key_scope", "invalid_session_key", "session_key_revoked", "session_key_expired", "session_key_unsupported", "too_many_session_keys", "access",
]);

/**
 * The reason the node refused the whole request, or null when it ran. A refusal is a lone
 * `order_rejected` with `client_id` 0, and so is the rejection of entry 0 when it is the only
 * event, so the two are told apart here: with several entries every one of them yields at least
 * one event, so a lone event is the request's; with one entry it is the request's only when its
 * reason is a request-level kind. A refusal the engine adds later that is not in
 * `REQUEST_LEVEL` is read as the one entry's.
 */
export function wholeRefusal(events: readonly EngineEvent[], entryCount: number): Reject | null {
  const [only] = events;
  if (events.length !== 1 || only === undefined || only.type !== "order_rejected" || only.client_id !== 0) return null;
  return entryCount > 1 || REQUEST_LEVEL.has(only.reason.kind) ? only.reason : null;
}

/** What became of one entry of a close-all. */
export type EntryOutcome =
  | { market: MarketId; result: "closed" }
  | { market: MarketId; result: "refused"; reason: Reject }
  /** Neither a fill nor a rejection came back for it; the page reads the account again to show where it stands. */
  | { market: MarketId; result: "unconfirmed" };

export type CloseAllOutcome = { kind: "refused"; reason: Reject } | { kind: "entries"; entries: EntryOutcome[] };

/** Matches each entry, by its list index and its market, to its rejection or its fill. */
export function closeAllOutcome(markets: readonly MarketId[], events: readonly EngineEvent[]): CloseAllOutcome {
  const reason = wholeRefusal(events, markets.length);
  if (reason !== null) return { kind: "refused", reason };
  return {
    kind: "entries",
    entries: markets.map((market, index): EntryOutcome => {
      const refused = events.find((e) => e.type === "order_rejected" && e.client_id === index);
      if (refused !== undefined && refused.type === "order_rejected") return { market, result: "refused", reason: refused.reason };
      return events.some((e) => e.type === "fill" && e.market === market) ? { market, result: "closed" } : { market, result: "unconfirmed" };
    }),
  };
}

const positions = (n: number) => `${n} ${n === 1 ? "position" : "positions"}`;

/**
 * Why one market's position did not close, as a sentence that names it.
 * Error cases:
 * - the entry closed, which has no reason; the caller passes only the others
 */
function whyNot(symbol: string, pricing: MarketPricing | undefined, outcome: EntryOutcome): string {
  if (outcome.result === "unconfirmed") return `The ${symbol} position has not yet been confirmed as closed.`;
  if (outcome.result === "closed") throw new Error("a closed entry has no reason");
  const { reason } = outcome;
  switch (reason.kind) {
    case "slippage": return `The ${symbol} position was not closed, because the price moved by more than your maximum slippage.`;
    case "market_closed": return `The ${symbol} position was not closed, because its market is closed.`;
    case "no_price": return noPriceClose(symbol, pricing);
    // A position closed elsewhere since the list was built: the engine refuses the empty reduce-only order.
    case "reduce_only": return `The ${symbol} position had already been closed.`;
    default: return `The ${symbol} position was not closed. ${describeReject(reason)}`;
  }
}

/**
 * What a close-all click says when something was not closed: how many did, and each market that did not, by name, with why it
 * has no price where `pricingOf` says. Null when every position closed, which the list shows.
 */
export function describeCloseAll(outcome: CloseAllOutcome, symbolOf: (market: MarketId) => string, pricingOf: (market: MarketId) => MarketPricing | undefined = () => undefined): string | null {
  if (outcome.kind === "refused") return `No positions were closed. ${describeReject(outcome.reason)}`;
  const { entries } = outcome;
  const failed = entries.filter((e) => e.result !== "closed");
  if (failed.length === 0) return null;
  const closed = entries.length - failed.length;
  const reasons = failed.map((e) => whyNot(symbolOf(e.market), pricingOf(e.market), e)).join(" ");
  return closed === 0 ? `No positions were closed. ${reasons}` : `${closed} of ${positions(entries.length)} ${closed === 1 ? "was" : "were"} closed. ${reasons}`;
}

/** What a cancel-all click says when the node refused it; null otherwise, since the orders leave the list. Any rejection is the whole request's: it has no entries. */
export function describeCancelAll(events: readonly EngineEvent[]): string | null {
  const refused = events.find((e) => e.type === "order_rejected");
  return refused !== undefined && refused.type === "order_rejected" ? `No orders were cancelled. ${describeReject(refused.reason)}` : null;
}
