/**
 * The mock's reads of its binary options: each strike's live quote, why it takes no order, what a buy of each side
 * still takes under the caps, `GET /v1/binaries` and the account read's `binaries`, as the engine's V107 `binary::quote`,
 * `binary::caps` and `crates/node/src/api/binaries.rs` give them.
 */

import { fixedToWire, mulFixed, SCALE, type Fixed } from "../fixed";
import type { BinariesView, BinaryExpiryWire, HistoryQuestion, BinaryHoldingWire, BinaryStrikeWire, BinaryUntradable } from "../engine/binary-types";
import type { MarketId } from "../engine/types";
import { houseNav } from "./accounts";
import { yesQuote, type YesQuote } from "./binary-model";
import { MOCK_BINARY_TERMS, termsOf, type BinaryHolding, type MockStrike, type UnderlyingTerms } from "./binaries-state";
import type { MockState } from "./state";

/** The question a history row names, as the node's account history states it for a strike it holds the terms of. */
export function questionOfStrike(state: MockState, strike: MockStrike): HistoryQuestion {
  return { underlying: strike.underlying, underlying_symbol: state.markets.get(strike.underlying)?.listed.spec.symbol ?? null, kind: strike.kind, strike: fixedToWire(strike.strike), expiry_ms: strike.expiryMs, market: strike.market };
}

/** The price tick, 0.1 cent, in bps of the 1 a contract pays. */
const PRICE_TICK_BPS = 10;
/** The least time between two sets of a level. */
const MIN_SET_INTERVAL_MS = 5_000;

/** The index an underlying's bets price from: its mid while its market can deal, none while it is closed or halted. */
export function binaryIndex(state: MockState, underlying: MarketId): Fixed | null {
  const market = state.markets.get(underlying);
  return market === undefined || !market.open || market.halted ? null : market.mid;
}

/** Whether `terms`' volatility level prices now: set, and younger than its staleness. */
export function levelFresh(state: MockState, terms: UnderlyingTerms): boolean {
  const setAt = state.binaries.levelSetAt.get(terms.market);
  return setAt !== undefined && state.now < setAt + terms.stalenessMs;
}

/**
 * The terms `strike` lists under.
 * Error cases:
 * - a strike of an underlying the mock lists no bets on; the mock lists strikes only from `MOCK_BINARY_TERMS`
 */
export function strikeTerms(strike: MockStrike): UnderlyingTerms {
  const terms = termsOf(strike.underlying);
  if (terms === undefined) throw new Error(`no binary terms for market ${strike.underlying}`);
  return terms;
}

/** The cut-off of `strike`: from it nothing trades until settlement. */
export function cutoffOf(strike: MockStrike): number {
  return strike.expiryMs - strikeTerms(strike)[strike.kind].cutoffMs;
}

/** The strike's live yes quote: none while the level is stale, the underlying has no index, or the maths prices nothing. */
export function strikeQuote(state: MockState, strike: MockStrike): YesQuote | null {
  const terms = strikeTerms(strike);
  const spot = binaryIndex(state, strike.underlying);
  if (!levelFresh(state, terms) || spot === null) return null;
  return yesQuote(spot, strike.strike, terms.levelBps, strike.expiryMs - state.now, terms[strike.kind].quote);
}

/** Why the strike takes no order now, in the order the engine checks: the cut-off, the level, the index, the quote, then a reduce-only underlying. */
export function untradableOf(state: MockState, strike: MockStrike, quote: YesQuote | null): BinaryUntradable | null {
  const terms = strikeTerms(strike);
  if (state.now >= cutoffOf(strike)) return "past_cutoff";
  if (!state.binaries.levelSetAt.has(terms.market)) return "no_level";
  if (!levelFresh(state, terms)) return "stale_level";
  if (quote === null) return binaryIndex(state, strike.underlying) === null ? "no_index" : "no_quote";
  return state.markets.get(strike.underlying)?.reduceOnly === true ? "reduce_only" : null;
}

/** The share of the house's capital a strike of `strike`'s kind may cost it, at its NAV now. */
export function strikeCap(state: MockState, strike: MockStrike): Fixed {
  const nav = houseNav(state);
  return nav <= 0n ? 0n : (nav * BigInt(strikeTerms(strike)[strike.kind].strikeShareTenthBps)) / 100_000n;
}

/**
 * The whole contracts a buy of each side still takes under the strike's caps: its contract ceiling, and its share of the
 * house's capital, which each contract bought adds what the house would lose on it to. The engine's per-expiry cap is not modelled.
 */
export function capacityOf(state: MockState, strike: MockStrike, quote: YesQuote): { yes: Fixed; no: Fixed } {
  const { book } = strike;
  const ceiling = strikeTerms(strike)[strike.kind].maxContracts;
  const cap = strikeCap(state, strike);
  const whole = (value: Fixed) => (value <= 0n ? 0n : (value / SCALE) * SCALE);
  const take = (held: Fixed, loss: Fixed, lossEach: Fixed) => {
    const byShare = lossEach <= 0n ? ceiling : ((cap - loss) * SCALE) / lossEach;
    return whole(byShare < ceiling - held ? byShare : ceiling - held);
  };
  // A yes contract bought at the ask costs the house one less the ask if yes wins; a no contract, bought at one less the bid, costs it the bid.
  return { yes: take(book.yes, book.yes - book.yesPaid, SCALE - quote.ask), no: take(book.no, book.no - book.noPaid, quote.bid) };
}

/** One strike of the read. */
function strikeView(state: MockState, strike: MockStrike): BinaryStrikeWire {
  const quote = strikeQuote(state, strike);
  const reason = untradableOf(state, strike, quote);
  const side = (bid: Fixed, ask: Fixed, mid: Fixed) => ({ bid: fixedToWire(bid), ask: fixedToWire(ask), mid: fixedToWire(mid) });
  const capacity = reason === null && quote !== null ? capacityOf(state, strike, quote) : null;
  return {
    market: strike.market, symbol: strike.symbol, strike: fixedToWire(strike.strike),
    ...(quote === null ? {} : { yes: side(quote.bid, quote.ask, quote.mid), no: side(SCALE - quote.ask, SCALE - quote.bid, SCALE - quote.mid) }),
    tradable: reason === null,
    ...(reason === null ? {} : { reason }),
    ...(capacity === null ? {} : { capacity: { yes: fixedToWire(capacity.yes), no: fixedToWire(capacity.no) } }),
  };
}

/** `terms`' listed expiries, by expiry and then kind, daily first, each with its strikes from the lowest. */
function expiriesOf(state: MockState, terms: UnderlyingTerms): BinaryExpiryWire[] {
  const groups = new Map<string, MockStrike[]>();
  for (const strike of state.binaries.strikes.values()) {
    if (strike.underlying !== terms.market) continue;
    const key = `${strike.expiryMs}:${strike.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), strike]);
  }
  return [...groups.values()]
    .flatMap((strikes) => {
      const first = strikes[0];
      if (first === undefined) return [];
      const kindTerms = terms[first.kind];
      const sorted = [...strikes].sort((a, b) => (a.strike < b.strike ? -1 : a.strike > b.strike ? 1 : 0));
      return [{ kind: first.kind, expiry_ms: first.expiryMs, cutoff_ms: first.expiryMs - kindTerms.cutoffMs, settlement_window_start_ms: first.expiryMs - kindTerms.windowMs, settlement_window_ms: kindTerms.windowMs, strikes: sorted.map((strike) => strikeView(state, strike)) }];
    })
    .sort((a, b) => a.expiry_ms - b.expiry_ms || (a.kind === b.kind ? 0 : a.kind === "daily" ? -1 : 1));
}

/** `GET /v1/binaries` now. The level's range is its bounds: the mock's operator never moves the level, so no step narrows it. */
export function binariesViewOf(state: MockState): BinariesView {
  return {
    now_ms: state.now, price_tick_bps: PRICE_TICK_BPS, min_set_interval_ms: MIN_SET_INTERVAL_MS,
    underlyings: MOCK_BINARY_TERMS.map((terms) => {
      const setAt = state.binaries.levelSetAt.get(terms.market);
      return {
        market: terms.market, symbol: state.markets.get(terms.market)?.listed.spec.symbol ?? `market ${terms.market}`, named: true,
        ...(setAt === undefined ? {} : {
          volatility: { level_bps: terms.levelBps, set_at_ms: setAt, staleness_ms: terms.stalenessMs, shortest_staleness_ms: terms.stalenessMs, prices: levelFresh(state, terms), prices_until_ms: setAt + terms.stalenessMs, floor_bps: terms.floorBps, ceiling_bps: terms.ceilingBps },
        }),
        vol_range: { min_bps: terms.floorBps, max_bps: terms.ceilingBps },
        expiries: expiriesOf(state, terms),
      };
    }),
  };
}

/** What a holding paid: its contracts at the yes price for yes, or one less it for no. */
export function collateralOf(holding: BinaryHolding): Fixed {
  const contracts = holding.qty < 0n ? -holding.qty : holding.qty;
  return mulFixed(contracts, holding.qty < 0n ? SCALE - holding.entry : holding.entry);
}

/** The account read's `binaries` for `address`, absent while it holds none. */
export function binaryHoldingsOf(state: MockState, address: string): Record<string, BinaryHoldingWire> | undefined {
  const held = state.binaries.holdingsOf(address);
  if (held.size === 0) return undefined;
  const view: Record<string, BinaryHoldingWire> = {};
  for (const [market, holding] of held) {
    const strike = state.binaries.strikes.get(market);
    if (strike === undefined) continue;
    const yes = holding.qty > 0n;
    const contracts = yes ? holding.qty : -holding.qty;
    const quote = strikeQuote(state, strike);
    view[String(market)] = {
      symbol: strike.symbol, strike: fixedToWire(strike.strike), expiry_ms: strike.expiryMs, side: yes ? "yes" : "no",
      contracts: fixedToWire(contracts), paid_per_contract: fixedToWire(yes ? holding.entry : SCALE - holding.entry),
      ...(quote === null ? {} : { sell_back: fixedToWire(mulFixed(contracts, yes ? quote.bid : SCALE - quote.ask)) }),
      payout_if_wins: fixedToWire(contracts),
    };
  }
  return view;
}
