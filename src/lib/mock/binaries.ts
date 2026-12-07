/**
 * The mock's binary options on each tick (the engine's V107 `binary::list` and `binary::settle`): the mock's operator
 * keeps each underlying's volatility level fresh, each settlement window counts the index through the interval, every
 * expiry that has passed is paid or voided, and the next ladder of each kind lists once its expiry is the first that can
 * still trade.
 */

import { fixedToWire, type Fixed } from "../fixed";
import type { BinaryEvent, BinaryExpiryKind } from "../engine/binary-types";
import type { EngineEvent, StreamMessage } from "../engine/types";
import { deviationOf, gridStrikes, roundStep } from "./binary-model";
import { binaryIndex, collateralOf, levelFresh, questionOfStrike } from "./binary-quotes";
import { MOCK_BINARY_TERMS, type MockStrike, type UnderlyingTerms } from "./binaries-state";
import { mockHex } from "./hex";
import type { MockState } from "./state";

/** A holder's payout at a settlement: a row the history lists, which no command logs. */
type PayoutRow = Extract<BinaryEvent, { type: "binary_payout" }>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The hour of the day, UTC, a bet expires at. */
const EXPIRY_HOUR = 8;
/** How often the mock's operator sets a level again, well inside the shortest staleness. */
const LEVEL_EVERY_MS = 60_000;
/** The most strikes one ladder holds, as the engine's `MAX_LADDER_STRIKES`. */
const MAX_LADDER_STRIKES = 64;

/** The first expiry of `kind` strictly after `afterMs`: every day at 08:00 UTC, or Fridays (day 1 of the epoch's week, a Thursday) for a weekly. */
export function nextExpiry(kind: BinaryExpiryKind, afterMs: number): number {
  for (let day = Math.floor(afterMs / DAY_MS); ; day += 1) {
    const expiry = day * DAY_MS + EXPIRY_HOUR * HOUR_MS;
    if (expiry > afterMs && (kind === "daily" || ((day % 7) + 7) % 7 === 1)) return expiry;
  }
}

/** The first expiry of `kind` whose cut-off is still ahead of `nowMs`: the one a ladder listed now trades to. */
export function tradableExpiry(kind: BinaryExpiryKind, cutoffMs: number, nowMs: number): number {
  let expiry = nextExpiry(kind, nowMs);
  while (expiry - cutoffMs <= nowMs) expiry = nextExpiry(kind, expiry);
  return expiry;
}

/** `YYYYMMDD` of `ms`, in UTC, as the engine names a strike's expiry date. */
function dateTag(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
}

/**
 * Counts each open settlement window forward from `previousMs` to the clock, or to its end: the index times the time it held, and the
 * time it was present. Called before the tick moves the markets, so each interval counts the index the last step left, which held
 * through it, as the engine's `count_binary_windows` runs before a command acts; the index is present as the bets' quotes see it
 * (`binaryIndex`), so a halt counts as missing from the tick it is set in, as it stops the quotes there.
 */
export function countBinaryWindows(state: MockState, previousMs: number): void {
  for (const window of state.binaries.windows.values()) {
    const from = Math.max(previousMs, window.startMs);
    const to = Math.min(state.now, window.endMs);
    const index = binaryIndex(state, window.underlying);
    if (to <= from || index === null) continue;
    window.weighted += index * BigInt(to - from);
    window.presentMs += to - from;
  }
}

/** Pays or voids every strike of each window that has ended, and removes the strikes and the window. */
function settle(state: MockState): { events: EngineEvent[]; payouts: PayoutRow[] } {
  const events: EngineEvent[] = [];
  const payouts: PayoutRow[] = [];
  for (const [key, window] of state.binaries.windows) {
    if (window.endMs > state.now) continue;
    state.binaries.windows.delete(key);
    const windowMs = window.endMs - window.startMs;
    // More than a sixth of the window without an index voids the expiry, and every holder is refunded what it paid.
    const voided = window.presentMs === 0 || (windowMs - window.presentMs) * 6 > windowMs;
    const average = window.presentMs === 0 ? null : window.weighted / BigInt(window.presentMs);
    const strikes = [...state.binaries.strikes.values()].filter((s) => s.underlying === window.underlying && s.kind === window.kind && s.expiryMs === window.endMs);
    for (const strike of strikes) {
      const yes = !voided && average !== null && average >= strike.strike;
      let paid = 0n;
      const holders = state.binaries.holdersOf(strike.market);
      for (const [account, holding] of holders) {
        const wins = (holding.qty > 0n) === yes;
        const payout = voided ? collateralOf(holding) : wins ? (holding.qty < 0n ? -holding.qty : holding.qty) : 0n;
        state.account(account).balance += payout;
        state.houseCash -= payout;
        paid += payout;
        state.binaries.holdingsOf(account).delete(strike.market);
        payouts.push({ type: "binary_payout", account, market: strike.market, qty: fixedToWire(holding.qty), payout: fixedToWire(payout), question: questionOfStrike(state, strike) });
      }
      state.binaries.strikes.delete(strike.market);
      events.push({
        type: "binary_settled", market: strike.market, strike: fixedToWire(strike.strike), expiry_ms: strike.expiryMs, average: average === null ? null : fixedToWire(average),
        yes, void: voided, holders: holders.length, paid: fixedToWire(paid), payouts_root: `0x${holders.length === 0 ? "0".repeat(64) : mockHex(`payouts:${strike.market}`, 32)}`,
      });
    }
  }
  return { events, payouts };
}

/** The strikes of the ladder of `kind` expiring at `expiryMs`, listed now at `spot`, and for a weekly the daily step its week keeps. */
function ladderOf(state: MockState, terms: UnderlyingTerms, kind: BinaryExpiryKind, spot: Fixed, expiryMs: number): Fixed[] {
  const deviation = deviationOf(spot, terms.levelBps, expiryMs - state.now);
  const reach = (deviation * 5n) / 2n;
  if (kind === "daily") return gridStrikes(spot, state.binaries.weekSteps.get(terms.market) ?? roundStep(deviation / 2n), 0n, reach);
  // A weekly's step is the whole multiple of the daily step nearest its own spacing, its grid half a daily rung off the daily's, so no one move reaches both.
  const dailyExpiry = tradableExpiry("daily", terms.daily.cutoffMs, state.now);
  const dailyStep = roundStep(deviationOf(spot, terms.levelBps, dailyExpiry - state.now) / 2n);
  const multiple = (deviation / 2n + dailyStep / 2n) / dailyStep;
  state.binaries.weekSteps.set(terms.market, dailyStep);
  return gridStrikes(spot, dailyStep * (multiple < 1n ? 1n : multiple), dailyStep / 2n, reach);
}

/** Lists the ladder of each kind of each underlying whose first tradable expiry has none, once its level prices and its market has an index. */
function list(state: MockState): EngineEvent[] {
  const events: EngineEvent[] = [];
  for (const terms of MOCK_BINARY_TERMS) {
    const spot = binaryIndex(state, terms.market);
    const symbol = state.markets.get(terms.market)?.listed.spec.symbol;
    if (spot === null || symbol === undefined || !levelFresh(state, terms)) continue;
    // The weekly first, as it sets the daily step its week's dailies keep.
    for (const kind of ["weekly", "daily"] as const) {
      const expiryTerms = terms[kind];
      const expiryMs = tradableExpiry(kind, expiryTerms.cutoffMs, state.now);
      const listedKey = `${terms.market}:${kind}`;
      if ((state.binaries.listedUntil.get(listedKey) ?? 0) >= expiryMs) continue;
      const strikes = ladderOf(state, terms, kind, spot, expiryMs).slice(0, MAX_LADDER_STRIKES);
      for (const strike of strikes) {
        const listed: MockStrike = { market: state.binaries.nextId++, underlying: terms.market, kind, strike, expiryMs, symbol: `${symbol}-${dateTag(expiryMs)}-${kind === "daily" ? "D" : "W"}-${fixedToWire(strike)}`, book: { yes: 0n, no: 0n, yesPaid: 0n, noPaid: 0n } };
        state.binaries.strikes.set(listed.market, listed);
        events.push({ type: "binary_listed", market: listed.market, underlying: terms.market, kind, strike: fixedToWire(strike), expiry_ms: expiryMs });
      }
      state.binaries.listedUntil.set(listedKey, expiryMs);
      const windowKey = `${terms.market}:${expiryMs}:${kind}`;
      if (!state.binaries.windows.has(windowKey)) state.binaries.windows.set(windowKey, { underlying: terms.market, kind, startMs: expiryMs - expiryTerms.windowMs, endMs: expiryMs, weighted: 0n, presentMs: 0 });
    }
  }
  return events;
}

/**
 * The binaries' part of a tick, once its windows are counted (`countBinaryWindows`): the levels set again, the expiries settled and the
 * ladders listed, with the events the tick logs and the payout rows its history lists.
 */
export function stepBinaries(state: MockState): { events: EngineEvent[]; payouts: PayoutRow[] } {
  for (const terms of MOCK_BINARY_TERMS) {
    const setAt = state.binaries.levelSetAt.get(terms.market);
    if (setAt === undefined || state.now - setAt >= LEVEL_EVERY_MS) state.binaries.levelSetAt.set(terms.market, state.now);
  }
  const settled = settle(state);
  return { events: [...settled.events, ...list(state)], payouts: settled.payouts };
}

/** Indexes each payout row under the tick that settled it, after every event the tick logged, as the node's history derives them. */
export function recordPayouts(state: MockState, message: StreamMessage, payouts: readonly PayoutRow[]): void {
  payouts.forEach((event, offset) => {
    const index = message.events.length + offset;
    const items = state.history.get(event.account) ?? [];
    items.push({ cursor: `${message.seq}:${index}`, seq: message.seq, index, ts: message.ts, event });
    state.history.set(event.account, items);
  });
}

/** Takes `address`'s bets out of the mock with it, the contracts and premiums they added to each strike's book included. */
export function forgetBinaryHoldings(state: MockState, address: string): void {
  for (const [market, holding] of state.binaries.drop(address)) {
    const strike = state.binaries.strikes.get(market);
    if (strike === undefined) continue;
    const paid = collateralOf(holding);
    const { book } = strike;
    strike.book = holding.qty > 0n ? { ...book, yes: book.yes - holding.qty, yesPaid: book.yesPaid - paid } : { ...book, no: book.no + holding.qty, noPaid: book.noPaid - paid };
  }
}
