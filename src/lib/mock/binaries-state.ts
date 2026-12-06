/**
 * The mock's binary options (the engine's V107): the terms each underlying lists bets under, the strikes listed, each
 * expiry's settlement window and every holding, as `engine_core::binary` holds them.
 */

import { fixedFromInt, SCALE, type Fixed } from "../fixed";
import type { BinaryExpiryKind } from "../engine/binary-types";
import type { MarketId } from "../engine/types";
import type { QuoteTerms } from "./binary-model";

/** The first market id the engine lists a binary at. */
export const BINARY_ID_BASE = 1_073_741_824;

/** One expiry kind's terms: its windows, its pricing and its caps. */
export interface ExpiryTerms {
  kind: BinaryExpiryKind;
  /** The settlement window before expiry whose average index settles the bets. */
  windowMs: number;
  /** How long before expiry nothing trades. */
  cutoffMs: number;
  quote: QuoteTerms;
  /** The most a strike's worse side, less its holders' premiums, may cost the house, in tenths of a bp of its capital. */
  strikeShareTenthBps: number;
  /** The most contracts of one side a strike takes. */
  maxContracts: Fixed;
}

/** One underlying's terms: the volatility level the mock's operator keeps it at and its two expiry kinds. */
export interface UnderlyingTerms {
  market: MarketId;
  /** The simulation's own volatility, a year, in bps: the move a second its market simulates at, over a year's seconds. */
  levelBps: number;
  stalenessMs: number;
  floorBps: number;
  ceilingBps: number;
  daily: ExpiryTerms;
  weekly: ExpiryTerms;
}

const MINUTE = 60_000;

/** The pricing every expiry of an underlying shares: the base and largest spreads and the tick of 0.1 cent. */
const quoteTerms = (lagMoveTenthBps: number): QuoteTerms => ({ lagMoveTenthBps, baseSpread: (35n * SCALE) / 1_000n, maxSpread: SCALE / 5n, tick: SCALE / 1_000n });

/** An expiry kind's windows, a 30-minute average and a cut-off 45 minutes before expiry, with its caps. */
const expiry = (kind: BinaryExpiryKind, lagMoveTenthBps: number, strikeShareTenthBps: number, maxContracts: number): ExpiryTerms => ({
  kind, windowMs: 30 * MINUTE, cutoffMs: 45 * MINUTE, quote: quoteTerms(lagMoveTenthBps), strikeShareTenthBps, maxContracts: fixedFromInt(maxContracts),
});

/** BTC-USD's and ETH-USD's terms: the engine's production genesis (`config/production-genesis.toml`), at the mock's own volatility. */
export const MOCK_BINARY_TERMS: readonly UnderlyingTerms[] = [
  { market: 1, levelBps: 9_000, stalenessMs: 10 * MINUTE, floorBps: 1_000, ceilingBps: 17_500, daily: expiry("daily", 17, 1_536, 130_000), weekly: expiry("weekly", 17, 2_255, 740_000) },
  { market: 2, levelBps: 11_800, stalenessMs: 15 * MINUTE, floorBps: 1_000, ceilingBps: 22_500, daily: expiry("daily", 26, 1_526, 130_000), weekly: expiry("weekly", 26, 2_139, 410_000) },
];

/** What a strike's holders hold, each side's contracts and the premiums its holders paid for them. */
export interface StrikeBook {
  yes: Fixed;
  no: Fixed;
  yesPaid: Fixed;
  noPaid: Fixed;
}

/** One listed strike. */
export interface MockStrike {
  market: MarketId;
  underlying: MarketId;
  kind: BinaryExpiryKind;
  strike: Fixed;
  expiryMs: number;
  symbol: string;
  book: StrikeBook;
}

/** One holding: yes positive and no negative, at the average yes price paid, as the engine's `Position`. */
export interface BinaryHolding {
  qty: Fixed;
  entry: Fixed;
}

/** One expiry's settlement window: the index weighted by the time it held, and the time it was present, so far. */
export interface SettlementWindow {
  underlying: MarketId;
  kind: BinaryExpiryKind;
  startMs: number;
  endMs: number;
  /** The index times the milliseconds it held, summed. */
  weighted: bigint;
  presentMs: number;
}

/** The binaries' state, which a mock node holds from its start. */
export class MockBinaries {
  nextId = BINARY_ID_BASE;
  /** The listed strikes, by market id. */
  readonly strikes = new Map<MarketId, MockStrike>();
  /** The latest expiry each underlying's kind is listed to, by `underlying:kind`. */
  readonly listedUntil = new Map<string, number>();
  /** The daily step each underlying's week keeps, set when its weekly lists. */
  readonly weekSteps = new Map<MarketId, Fixed>();
  /** The open settlement windows, by `underlying:expiry:kind`. */
  readonly windows = new Map<string, SettlementWindow>();
  /** When the mock's operator last set each underlying's level. */
  readonly levelSetAt = new Map<MarketId, number>();
  /** Every holding, by lowercase account address and then market. */
  private readonly holdings = new Map<string, Map<MarketId, BinaryHolding>>();

  /** `address`'s holdings, created empty on first reference. */
  holdingsOf(address: string): Map<MarketId, BinaryHolding> {
    const key = address.toLowerCase();
    let held = this.holdings.get(key);
    if (held === undefined) {
      held = new Map();
      this.holdings.set(key, held);
    }
    return held;
  }

  /** Removes `address`'s holdings, returning them: a reset account takes its bets with it. */
  drop(address: string): Map<MarketId, BinaryHolding> {
    const key = address.toLowerCase();
    const held = this.holdings.get(key) ?? new Map<MarketId, BinaryHolding>();
    this.holdings.delete(key);
    return held;
  }

  /** Every account holding `market`, with its holding, in address order as the engine's settlement pays them. */
  holdersOf(market: MarketId): [string, BinaryHolding][] {
    const holders: [string, BinaryHolding][] = [];
    for (const [account, held] of this.holdings) {
      const holding = held.get(market);
      if (holding !== undefined) holders.push([account, holding]);
    }
    return holders.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
}

/** The terms `underlying` lists under, if it lists bets. */
export function termsOf(underlying: MarketId): UnderlyingTerms | undefined {
  return MOCK_BINARY_TERMS.find((terms) => terms.market === underlying);
}
