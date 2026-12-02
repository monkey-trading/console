/** What the account notice says of a stream message: what happened to the account that no control the trader pressed can say. */

import type { MarketId, StreamMessage } from "../engine/types";
import type { HouseParams } from "../house";
import type { Notice } from "./state";
import { levelClosedSentence, trailNotAttachedSentence } from "../level-words";
import { isMine } from "./feed";

/**
 * The notice for `message`, or null: a close-out first, then a take profit or stop loss that closed a
 * position (from V79), then resting orders the node cancelled later on a tick. Each changes the account with
 * no control the trader pressed to say why. A level that closed a position did what the trader set it to do,
 * so it is a status; the others are failures.
 */
export function accountNotice(message: StreamMessage, viewer: string | undefined, params: HouseParams | null, symbolOf: (id: MarketId) => string): Pick<Notice, "text" | "tone"> | null {
  const failure = (text: string) => ({ text, tone: "error" as const });
  const closedOut = message.events.some((event) => event.type === "close_out" && isMine(event, viewer));
  if (closedOut) return failure(`Your positions were closed out because your equity fell below the close-out level${params === null ? "" : ` of ${params.closeoutLevelBps / 100}% of your margin requirement`}. They were closed at the market price, and the details are shown in History.`);
  // A trailing stop an order named that its fill could not attach: the order was executed without it.
  const unattached = message.events.flatMap((event) => (event.type === "position_levels_removed" && isMine(event, viewer) && event.trail_bps !== undefined && (event.reason === "too_many_trails" || event.reason === "trail_unpriceable") ? [trailNotAttachedSentence(symbolOf(event.market), event.trail_bps, event.reason)] : []));
  if (unattached.length > 0) return failure(unattached.join(" "));
  const reached = message.events.flatMap((event) => {
    if (event.type !== "position_level_triggered" || !isMine(event, viewer)) return [];
    const fill = message.events.find((e) => e.type === "fill" && e.order_id === event.order_id);
    // The trigger names a stop loss for a trailing stop too; the removal in the same message names its distance.
    const removed = message.events.find((e) => e.type === "position_levels_removed" && e.market === event.market && e.reason === event.level && isMine(e, viewer));
    const trail = removed?.type === "position_levels_removed" ? removed.trail_bps : undefined;
    return [levelClosedSentence(event.level, symbolOf(event.market), event.price, fill?.type === "fill" ? fill.price : null, trail)];
  });
  if (reached.length > 0) return { text: `${reached.join(" ")} The details are shown in History.`, tone: "info" };
  const cancelled = message.events.flatMap((event) => (event.type === "order_cancelled" && event.reason !== "client" && isMine(event, viewer) ? [event.order_id] : []));
  if (cancelled.length === 0) return null;
  return failure(`${cancelled.length === 1 ? `Order ${cancelled[0]}` : `Orders ${cancelled.join(", ")}`} could not be filled, so ${cancelled.length === 1 ? "it has" : "they have"} been cancelled.`);
}
