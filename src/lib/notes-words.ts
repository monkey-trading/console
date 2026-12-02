/** What the console says when the senior notes' rules refuse a request: the engine's own reasons (`engine_core::notes`), in plain words. */

import { fixedFromWire, formatUsd } from "./fixed";
import { asSentence } from "./format";

/** The reason the notes are closed to new subscriptions: until a vote raises their capacity, and before the notes exist. */
export const NOTES_CLOSED = "Senior notes are closed. New subscriptions open only when a vote of the elected operators, weighted by the MONKEY staked with each of them, raises the capacity of the notes above zero.";

/** The capacity a refusal for passing it names, in dollars, or null where the reason does not carry one. */
function capacityIn(reason: string): string | null {
  const named = /^the notes' claims would pass their capacity, (-?\d+(?:\.\d+)?) USD$/.exec(reason)?.[1];
  return named === undefined ? null : formatUsd(fixedFromWire(named));
}

/** What a refusal of a subscription for want of cash says: the amount the account may use, which is the cash it could withdraw. */
export function describeSubscriptionFunds(available: string): string {
  return `Insufficient funds. You can subscribe at most ${formatUsd(fixedFromWire(available))} at the moment, which is the cash you could withdraw.`;
}

/**
 * One refusal of a subscription or a redemption as a few sentences, from the reason the engine gives: what happened, why,
 * and what to do. A reason this does not know is shown as the engine words it, as a sentence of its own.
 */
export function describeNotesRefusal(reason: string): string {
  const capacity = capacityIn(reason);
  if (capacity !== null) return `This subscription was not accepted. It would take the notes above their capacity of ${capacity}. Please subscribe a smaller amount.`;
  switch (reason) {
    case "the senior notes are closed":
    case "the senior notes are not initialised": return NOTES_CLOSED;
    case "a subscription is at least 10 USD": return "The minimum subscription is 10 USDC.";
    case "a redemption of the account's notes is queued": return "This subscription was not accepted. A redemption of your notes is waiting to be paid, and you can subscribe again once it has been paid.";
    case "a redemption of the account's notes is already queued": return "A redemption of your notes is already waiting to be paid. You can request another once it has been paid.";
    case "the account holds no notes": return "You do not hold any senior notes, so there is nothing to redeem.";
    case "a redemption is at least 10 USD, or the whole claim": return "The minimum redemption is 10 USDC, unless you redeem your whole holding.";
    case "a redemption names an amount above nothing and in range": return "Enter an amount above zero.";
    case "a subscription names its amount, not the whole claim": return "A subscription names an amount. Enter the amount to subscribe and try again.";
  }
  if (reason.startsWith("senior notes need protocol")) return "This trading server does not offer senior notes yet.";
  return `This request was not accepted. ${asSentence(reason)}`;
}
