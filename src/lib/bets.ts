/**
 * Bets on yes or no questions (the engine's V107 binary options): the questions `GET /v1/binaries` lists, the account's
 * holdings from its read, the market order that buys or sells back a bet, and the checks a bet meets before it is sent.
 * A contract pays 1 USD if it wins; a buy of yes is a buy order at the yes ask, a buy of no a sell order at the yes bid,
 * and a sale back the opposite order of the same size (`docs/api.md`, "Binary options").
 */

import type { BinariesView, BinaryExpiryKind, BinaryHoldingWire, BinaryUntradable } from "./engine/binary-types";
import type { EngineEvent, MarketId, Side } from "./engine/types";
import { fixedFromWire, mulFixed, parseFixed, SCALE, type Fixed } from "./fixed";
import { MAX_INPUT } from "./levels";

/** The answer a bet takes. */
export type BetSide = "yes" | "no";

/** A side's prices: a buy pays `ask`, a sale back receives `bid`. */
export interface BetPrices {
  bid: Fixed;
  ask: Fixed;
}

/** One question: a strike's market and prices, whether it takes a bet now and what each side still takes. */
export interface BetStrike {
  market: MarketId;
  strike: Fixed;
  /** Null while the question has no price. */
  yes: BetPrices | null;
  no: BetPrices | null;
  tradable: boolean;
  reason: BinaryUntradable | null;
  /** The whole contracts a buy of each side still takes; null while the question takes no buy. */
  capacity: { yes: Fixed; no: Fixed } | null;
}

/** One expiry's questions, from the highest strike down. */
export interface BetExpiry {
  kind: BinaryExpiryKind;
  expiryMs: number;
  cutoffMs: number;
  strikes: readonly BetStrike[];
}

/** One underlying and its expiries, the soonest first. */
export interface BetUnderlying {
  market: MarketId;
  symbol: string;
  expiries: readonly BetExpiry[];
}

/** Every question listed now. */
export interface BetBoard {
  nowMs: number;
  underlyings: readonly BetUnderlying[];
}

/** One holding as the account read gives it, in the trader's terms. */
export interface BetHolding {
  market: MarketId;
  /** The underlying's symbol, from the strike's own symbol (`BTC-USD-20261205-D-100000`). */
  underlying: string;
  strike: Fixed;
  expiryMs: number;
  side: BetSide;
  contracts: Fixed;
  paidPerContract: Fixed;
  /** What selling the whole holding back pays now; null while its question has no price. */
  sellBack: Fixed | null;
  payoutIfWins: Fixed;
}

/** The ordinary market order a bet is: its side, the yes price it quotes and the most that price may move against it before it is refused. */
export interface BetOrder {
  side: Side;
  quoted: Fixed;
  /** In bps of the 1 USD a contract pays, as the engine applies a binary's bound (`crates/core/src/binary/order.rs`); the engine tightens it to the market's own and never widens it. */
  maxSlippageBps: number;
}

/** Why a bet is not sent: the contracts are not a whole number of at least one, past what the side takes, or cost more than the cash available. */
export type BetProblem = { kind: "contracts" } | { kind: "capacity"; max: Fixed } | { kind: "cash"; cost: Fixed; available: Fixed };

/** A bet the console may send, or why not. */
export type BetCheck = { ok: true; contracts: Fixed; cost: Fixed; maxCost: Fixed } | { ok: false; problem: BetProblem };

const prices = (wire: { bid: string; ask: string } | undefined): BetPrices | null => (wire === undefined ? null : { bid: fixedFromWire(wire.bid), ask: fixedFromWire(wire.ask) });

/**
 * The board from `GET /v1/binaries`: each underlying's expiries in time order, each expiry's questions from the highest strike down.
 * Error cases:
 * - a price, strike or capacity that is not a decimal; the server never signs one
 */
export function decodeBoard(view: BinariesView): BetBoard {
  return {
    nowMs: view.now_ms,
    underlyings: view.underlyings.map((underlying) => ({
      market: underlying.market,
      symbol: underlying.symbol,
      expiries: [...underlying.expiries]
        .sort((a, b) => a.expiry_ms - b.expiry_ms || (a.kind === b.kind ? 0 : a.kind === "daily" ? -1 : 1))
        .map((expiry) => ({
          kind: expiry.kind,
          expiryMs: expiry.expiry_ms,
          cutoffMs: expiry.cutoff_ms,
          strikes: expiry.strikes
            .map((strike) => ({
              market: strike.market,
              strike: fixedFromWire(strike.strike),
              yes: prices(strike.yes),
              no: prices(strike.no),
              tradable: strike.tradable,
              reason: strike.reason ?? null,
              capacity: strike.capacity === undefined ? null : { yes: fixedFromWire(strike.capacity.yes), no: fixedFromWire(strike.capacity.no) },
            }))
            .sort((a, b) => (a.strike > b.strike ? -1 : a.strike < b.strike ? 1 : 0)),
        })),
    })),
  };
}

/** The account read's holdings, the soonest expiry first and then the highest strike; undefined while it holds none, and a malformed entry left out. */
export function decodeHoldings(wire: Record<string, BinaryHoldingWire> | undefined): BetHolding[] | undefined {
  if (wire === undefined) return undefined;
  const holdings = Object.entries(wire).flatMap(([id, held]): BetHolding[] => {
    const [strike, contracts, paid, payout] = [parseFixed(held.strike), parseFixed(held.contracts), parseFixed(held.paid_per_contract), parseFixed(held.payout_if_wins)];
    const sellBack = held.sell_back === undefined ? null : parseFixed(held.sell_back);
    const market = Number(id);
    if (strike === null || contracts === null || paid === null || payout === null || (held.sell_back !== undefined && sellBack === null) || !Number.isSafeInteger(market)) return [];
    return [{ market, underlying: underlyingOf(held.symbol), strike, expiryMs: held.expiry_ms, side: held.side, contracts, paidPerContract: paid, sellBack, payoutIfWins: payout }];
  });
  return holdings.sort((a, b) => a.expiryMs - b.expiryMs || (a.strike > b.strike ? -1 : a.strike < b.strike ? 1 : 0));
}

/** The question `market` of `board`, if it is listed. */
export function strikeOf(board: BetBoard, market: MarketId): BetStrike | undefined {
  for (const underlying of board.underlyings) {
    for (const expiry of underlying.expiries) {
      const found = expiry.strikes.find((strike) => strike.market === market);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The underlying a strike's symbol names: everything before its date, as `BTC-USD` in `BTC-USD-20261205-D-100000`. */
export function underlyingOf(symbol: string): string {
  const parts = symbol.split("-");
  return parts.length > 3 ? parts.slice(0, -3).join("-") : symbol;
}

/**
 * The order that buys `side` at the price shown, or sells a holding of it back, bounded by `boundBps`, the underlying's slippage limit,
 * which a strike keeps from its listing: a buy of yes and a sale of no are buy orders, each quoting the yes price it deals at.
 */
export function betOrder(side: BetSide, action: "buy" | "sell", yes: BetPrices, boundBps: number): BetOrder {
  const buyOrder = (side === "yes") === (action === "buy");
  return { side: buyOrder ? "buy" : "sell", quoted: buyOrder ? yes.ask : yes.bid, maxSlippageBps: boundBps };
}

/** The order that sells a holding back at the price its row shows, bounded by `boundBps`, or null while the question has no price. */
export function sellBackOrder(holding: BetHolding, boundBps: number): BetOrder | null {
  if (holding.sellBack === null || holding.contracts <= 0n) return null;
  // The row's figure is the contracts at the yes bid, or at one less the yes ask for no, so it gives back the yes price it was read at.
  const each = (holding.sellBack * SCALE) / holding.contracts;
  return holding.side === "yes" ? { side: "sell", quoted: each, maxSlippageBps: boundBps } : { side: "buy", quoted: SCALE - each, maxSlippageBps: boundBps };
}

/**
 * The most one contract bought at `price` can cost: the price moved against the order by its whole bound, `boundBps` of the 1 USD a
 * contract pays, past which the engine refuses it, and never more than 1. A bound read as bps of the price instead is smaller, so this
 * bounds the fill either way.
 */
export function worstPrice(price: Fixed, boundBps: number): Fixed {
  const worst = price + (SCALE * BigInt(boundBps)) / 10_000n;
  return worst > SCALE ? SCALE : worst;
}

/**
 * Whether `text` is a bet that may be sent at `price` a contract: whole contracts of at least one, within what the side still
 * takes (`capacity`, null while unknown) and costing no more than `available`, the account's withdrawable cash (null while unread),
 * with the cost at the price shown and the most it can be, the order's bound of `boundBps` included.
 */
export function checkBet(text: string, price: Fixed, capacity: Fixed | null, available: Fixed | null, boundBps: number): BetCheck {
  const contracts = /^\d+$/.test(text.trim()) ? parseFixed(text.trim()) : null;
  if (contracts === null || contracts < SCALE || contracts > MAX_INPUT) return { ok: false, problem: { kind: "contracts" } };
  if (capacity !== null && contracts > capacity) return { ok: false, problem: { kind: "capacity", max: capacity } };
  const cost = mulFixed(contracts, price);
  if (available !== null && cost > available) return { ok: false, problem: { kind: "cash", cost, available } };
  return { ok: true, contracts, cost, maxCost: mulFixed(contracts, worstPrice(price, boundBps)) };
}

/** Whether `events` settle a question in `held`, every bet market the account has held: its payout is a history row that no event of the command names. */
export function settlesHeld(events: readonly EngineEvent[], held: ReadonlySet<MarketId>): boolean {
  return events.some((event) => event.type === "binary_settled" && held.has(event.market));
}

/** The holding in `market` as the engine signs it, yes positive and no negative, or zero with none. */
export function heldQty(holdings: readonly BetHolding[] | undefined, market: MarketId): Fixed {
  const held = holdings?.find((holding) => holding.market === market);
  return held === undefined ? 0n : held.side === "yes" ? held.contracts : -held.contracts;
}

/**
 * `events` newest first by their history cursor, `seq:index`: a later command first, and a later event of one command first.
 * Error cases:
 * - a cursor that is not `seq:index`; the server never signs one
 */
export function newestFirst<T extends { cursor: string }>(events: readonly T[]): T[] {
  const key = (cursor: string): [bigint, bigint] => {
    const match = /^(\d+):(\d+)$/.exec(cursor);
    if (match === null) throw new Error(`a history cursor is not seq:index: ${cursor}`);
    return [BigInt(match[1] ?? "0"), BigInt(match[2] ?? "0")];
  };
  return [...events].sort((a, b) => {
    const [[aSeq, aIndex], [bSeq, bIndex]] = [key(a.cursor), key(b.cursor)];
    return aSeq !== bSeq ? (aSeq > bSeq ? -1 : 1) : aIndex === bIndex ? 0 : aIndex > bIndex ? -1 : 1;
  });
}
