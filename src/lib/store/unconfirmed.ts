/**
 * What the store does when the stream withdraws log messages that no chain point confirmed, as a connection that resumes at the live
 * end after a long interruption does: nothing they showed stays on screen. What they showed alone is taken away here: their activity
 * lines, which bring back the lines they pushed below the list's end, their account notice, the stream's marks, and the chart's candles
 * from their time on. The feed's return then reads the rest again from signed answers: markets and the house, the account's positions,
 * orders and history, and the chart's series.
 */

import { TIMEFRAMES, type Bar, type TimeframeId } from "../bars";
import type { ConsoleState } from "./state";
import type { ConsoleStore } from "./store";

/**
 * The node's time for a check whose outcome no later read takes back: removing a stored key, disconnecting the wallet, opening a wallet
 * prompt, or holding a vote's answer final. It is the newest command a chain point has confirmed, 0 before one, never a time that a frame
 * no point has confirmed moved the shown clock to; a client whose every message is final as it is shown, the mock's, keeps the shown clock.
 */
export function confirmedNow(store: ConsoleStore): number {
  const { now } = store.getSnapshot();
  const confirmed = store.deps.client.confirmedMs?.();
  return confirmed === undefined ? now : Math.min(now, confirmed);
}

/**
 * The stream's connection ended: nothing a frame no chain point confirmed may hold state that a later confirmed frame or signed read
 * cannot take back. The streamed marks go, and the node clock goes back to `confirmedMs`, the time of the last frame a chain point
 * confirmed, or the device's before one; the feed's return reads the rest again. What acts on a message, a revoked key or a credited
 * deposit, takes only confirmed ones.
 */
export function dropProvisional(store: ConsoleStore, confirmedMs: number | undefined): void {
  store.pacing?.forget();
  if (confirmedMs !== undefined && confirmedMs < store.getSnapshot().now) store.patch({ now: confirmedMs });
}

/** Withdraws the messages at `offsets`, the earliest of whose commands was sequenced at `fromMs`, null when none was a command. */
export function withdrawUnconfirmed(store: ConsoleStore, offsets: readonly string[], fromMs: number | null): void {
  // Its marks from the withdrawn prices would outlast a read at an older seq.
  store.pacing?.forget();
  const state = store.getSnapshot();
  const shown = (offset: string | undefined) => offset !== undefined && offsets.includes(offset);
  const notices = { ...state.notices };
  if (shown(notices.account?.offset)) delete notices.account;
  store.patch({ feed: store.feedHold.keep(state.feed, (line) => !shown(line.offset)), notices, ...(fromMs === null ? {} : { bars: barsBefore(store, fromMs) }) });
  // The series are read again from the signed marks route as the chart asks for them.
  if (fromMs !== null) store.barsSeed.reset();
}

/** Every bar series cut before the bucket holding `fromMs`, with its record of ticks: a withdrawn mark's extremes leave with its bucket. */
function barsBefore(store: ConsoleStore, fromMs: number): ConsoleState["bars"] {
  return Object.fromEntries(Object.entries(store.getSnapshot().bars).map(([market, frames]) => {
    const cut = (seconds: number) => Math.floor(fromMs / 1000 / seconds) * seconds;
    for (const tf of TIMEFRAMES) {
      const ticks = store.barTicks[Number(market)]?.[tf.id];
      for (const at of [...(ticks?.keys() ?? [])]) if (at >= cut(tf.seconds)) ticks?.delete(at);
    }
    // `fromEntries` loses the key type; the keys are exactly the timeframes `TIMEFRAMES` lists.
    return [market, Object.fromEntries(TIMEFRAMES.map((tf) => [tf.id, frames[tf.id].filter((bar) => bar.time < cut(tf.seconds))])) as Record<TimeframeId, Bar[]>];
  }));
}
