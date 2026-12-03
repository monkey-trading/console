/** What the account notice says of a stream message: what happened to the account that no control the trader pressed can say. */

import type { EngineEvent, MarketId, StreamMessage } from "../engine/types";
import type { HouseParams } from "../house";
import type { Notice } from "./state";
import { guaranteedClosedSentence } from "../guaranteed-words";
import { levelClosedSentence, trailNotAttachedSentence } from "../level-words";
import { pairFilledSentence, pairLeftSentence, pairSplitSentence, pairUnfilledSentence } from "../pair-words";
import { MAIN_NAME } from "../sub-accounts";
import { isMine } from "./feed";

/**
 * The notice for `message`, or null: a close-out first, then a take profit or stop loss that closed a
 * position (from V79), then resting orders the node cancelled later on a tick. Each changes the account with
 * no control the trader pressed to say why. A level that closed a position did what the trader set it to do,
 * so it is a status; the others are failures. From V99 an order that went with its partner is told with the partner's fill or
 * cancel (`pairedCancels`); one the trader cancelled is not, since Orders shows both gone.
 */
export function accountNotice(message: StreamMessage, viewer: string | readonly string[] | undefined, params: HouseParams | null, symbolOf: (id: MarketId) => string, linkOf: LinkOf = () => undefined, nameOf: (account: string) => string | null = () => null, inUse?: string): Pick<Notice, "text" | "tone"> | null {
  // A wallet with sub-accounts hears of each one's events. What one account's events say never hides another's, so each account is judged alone and the notice names it: "In Sub-account 2: ...".
  const owners = [...new Set(message.events.flatMap((e) => ("account" in e && e.account !== null && isMine(e, viewer) ? [e.account.toLowerCase()] : [])))];
  const found = (owners.length > 1 ? owners : [undefined]).flatMap((owner) => {
    const events = owner === undefined ? message.events : message.events.filter((e) => !("account" in e) || e.account?.toLowerCase() === owner);
    const one = accountNoticeOf({ ...message, events }, owner ?? viewer, params, symbolOf, linkOf);
    if (one === null) return [];
    const account = owner ?? (typeof viewer === "string" ? undefined : events.flatMap((e) => ("account" in e && e.account !== null ? [e.account.toLowerCase()] : []))[0]);
    const name = account === undefined ? null : nameOf(account);
    // History shows the account in use: another account's details are there once it is selected.
    const elsewhere = inUse !== undefined && account !== undefined && account !== inUse.toLowerCase();
    const text = elsewhere ? one.text.replace("The details are shown in History.", "Select that account to see the details in its History.").replace("and the details are shown in History.", "and you can see the details in its History once you select that account.") : one.text;
    return [{ text: name === null ? text : `In ${name === MAIN_NAME ? "your main account" : name}: ${text}`, tone: one.tone }];
  });
  if (found.length === 0) return null;
  return { text: found.map((one) => one.text).join(" "), tone: found.some((one) => one.tone === "error") ? "error" : "info" };
}

/** The notice for `message` as it concerns the accounts `viewer` names. */
function accountNoticeOf(message: StreamMessage, viewer: string | readonly string[] | undefined, params: HouseParams | null, symbolOf: (id: MarketId) => string, linkOf: LinkOf): Pick<Notice, "text" | "tone"> | null {
  const failure = (text: string) => ({ text, tone: "error" as const });
  const closedOut = message.events.some((event) => event.type === "close_out" && isMine(event, viewer));
  if (closedOut) return failure(`Your positions were closed out because your equity fell below the close-out level${params === null ? "" : ` of ${params.closeoutLevelBps / 100}% of your margin requirement`}. They were closed at the market price, and the details are shown in History.`);
  // A trailing stop an order named that its fill could not attach: the order was executed without it.
  const unattached = message.events.flatMap((event) => (event.type === "position_levels_removed" && isMine(event, viewer) && event.trail_bps !== undefined && (event.reason === "too_many_trails" || event.reason === "trail_unpriceable") ? [trailNotAttachedSentence(symbolOf(event.market), event.trail_bps, event.reason)] : []));
  if (unattached.length > 0) return failure(unattached.join(" "));
  const reached = message.events.flatMap((event, at) => {
    if (event.type !== "position_level_triggered" || !isMine(event, viewer)) return [];
    const fill = message.events.find((e) => e.type === "fill" && e.order_id === event.order_id);
    // A guaranteed stop closed at its level, and the account paid its premium.
    const guaranteed = message.events.find((e) => e.type === "guaranteed_stop_filled" && e.order_id === event.order_id);
    if (guaranteed?.type === "guaranteed_stop_filled") return [guaranteedClosedSentence(symbolOf(event.market), guaranteed.level, guaranteed.closing_price, guaranteed.premium)];
    // The trigger names a stop loss for a trailing stop too. Its own closing fill produces the removal that names the distance: the first one after
    // it, before the next trigger in the market, which another close in the same command has.
    const after = message.events.slice(at + 1);
    const next = after.findIndex((e) => e.type === "position_level_triggered" && e.market === event.market);
    const own = (next === -1 ? after : after.slice(0, next)).find((e) => e.type === "position_levels_removed" && e.market === event.market && e.reason === event.level && isMine(e, viewer));
    const trail = own?.type === "position_levels_removed" ? own.trail_bps : undefined;
    return [levelClosedSentence(event.level, symbolOf(event.market), event.price, fill?.type === "fill" ? fill.price : null, trail)];
  });
  if (reached.length > 0) return { text: `${reached.join(" ")} The details are shown in History.`, tone: "info" };
  const paired = pairedCancels(message, viewer, linkOf);
  const open = (reasons: readonly string[]) => message.events.flatMap((event, at) => (event.type === "order_cancelled" && reasons.includes(event.reason) && !paired.consumed.has(at) && isMine(event, viewer) ? [event.order_id] : []));
  const [cancelled, split] = [open(["unfillable"]), open(["split"])];
  const plain = [
    ...(cancelled.length === 0 ? [] : [`${cancelled.length === 1 ? `Order ${cancelled[0]}` : `Orders ${cancelled.join(", ")}`} could not be filled, so ${cancelled.length === 1 ? "it has" : "they have"} been cancelled.`]),
    ...(split.length === 0 ? [] : [`${split.length === 1 ? `Order ${split[0]} was` : `Orders ${split.join(", ")} were`} cancelled because of a share split.`]),
  ];
  const sentences = [...plain, ...paired.sentences.map((s) => s.text)];
  if (sentences.length === 0) return null;
  // A pair that lost an order to a fill is a status, as a level that closed a position is; any order the market could not fill makes the whole notice a failure.
  return plain.length === 0 && paired.sentences.every((s) => s.tone === "info") ? { text: sentences.join(" "), tone: "info" } : failure(sentences.join(" "));
}

/** The order a working order is linked with, from the account before the message, if the account still holds it. */
type LinkOf = (order: number) => number | undefined;

/** One sentence of the notice, and whether it is a status or a failure. */
interface Statement { text: string; tone: "info" | "error" }

/**
 * What became of each order of a pair that left the book with its partner (`CancelReason::Linked`), told from the event that took its partner:
 * a fill, or a cancel the market made. A cancel the trader made says nothing. `consumed` holds the indexes of the cancels a sentence
 * already names, so the plain notice for orders that could not be filled does not count them again.
 */
function pairedCancels(message: StreamMessage, viewer: string | readonly string[] | undefined, linkOf: LinkOf): { sentences: Statement[]; consumed: Set<number> } {
  const consumed = new Set<number>();
  // The cause events a linked cancel has been paired with.
  const taken = new Set<number>();
  const sentences = message.events.flatMap<Statement>((event, at) => {
    if (event.type !== "order_cancelled" || event.reason !== "linked" || !isMine(event, viewer)) return [];
    // The partner is the order this one was linked with, from the account as it stood before this message. Where that is no longer known, it is the
    // order numbered next to it (a pair's two orders are numbered together) whose event no other cancel has taken, and only when exactly one is: two
    // such events could be its partner or another pair's, and a sentence naming the wrong one would be false. A split lists its cancels in order id
    // order, so the partner's event may come before or after this one.
    const known = linkOf(event.order_id);
    // A cause comes before its effect, but a split lists its cancels in order id order, so only a split's cancel may come after.
    const matches = (e: EngineEvent, index: number) => (e.type === "fill" || (e.type === "order_cancelled" && e.reason !== "linked")) && (index < at || (e.type === "order_cancelled" && e.reason === "split")) && (known === undefined ? Math.abs(e.order_id - event.order_id) === 1 && !taken.has(index) : e.order_id === known) && isMine(e, viewer);
    const found = message.events.flatMap((e, index) => (index !== at && matches(e, index) ? [index] : []));
    // One order may have two events (a closing slice's fill, then its cancel), so the neighbours are counted by order, and the order's latest earlier event is its cause.
    const orders = new Set(found.map((index) => (message.events[index] as { order_id: number }).order_id));
    const earlier = found.filter((index) => index < at).at(-1);
    const partner = known === undefined ? (orders.size === 1 ? (earlier ?? found[0] ?? -1) : -1) : (earlier ?? found[0] ?? -1);
    if (partner !== -1) taken.add(partner);
    const cause = message.events[partner];
    if (cause?.type === "fill") return [{ text: pairFilledSentence(cause.order_id, event.order_id), tone: "info" as const }];
    if (cause?.type !== "order_cancelled") return [{ text: pairLeftSentence(event.order_id), tone: "error" as const }];
    consumed.add(partner);
    if (cause.reason === "client") return [];
    return [{ text: cause.reason === "split" ? pairSplitSentence(cause.order_id, event.order_id) : cause.reason === "unfillable" ? pairUnfilledSentence(cause.order_id, event.order_id) : pairLeftSentence(event.order_id), tone: "error" as const }];
  });
  return { sentences, consumed };
}
