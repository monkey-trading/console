/** The mock node's state: markets, accounts, the vault's queue, and the log it streams. */

import { fixedFromInt, type Fixed } from "../fixed";
import type { HouseParams } from "../house";
import type { PortfolioGridWire } from "../engine/portfolio-types";
import type { Levels } from "../levels";
import { LAUNCH_CURVE } from "../holding-fee";
import { mulberry32, SEED } from "../prng";
import type {
  EligibilityClass,
  EngineCommand,
  EngineEvent,
  MarketId,
  OrderId,
  RestingOrder,
  StreamMessage,
  VolumeTierWire,
} from "../engine/types";
import { MARKETS, type ListedMarket } from "./markets";
import { MockMonkey } from "./monkey-state";
import { MockGovernance } from "./governance";
import { MockNotes } from "./notes-state";
import { MockBinaries } from "./binaries-state";
import { MockSubAccounts } from "./sub-accounts-state";
import { newBook, type VolumeBook } from "./volume";
import { MockOperators } from "./operators";
import { isOpen } from "../schedule";

/** Where the node's real-peer screening places the caller. */
export type Region = "allowed" | "united_states" | "sanctioned_jurisdiction";

export interface MarketRuntime {
  listed: ListedMarket;
  mid: Fixed;
  open: boolean;
  stress: number;
  /** The operator's stress floor; the effective level is the higher of this and the automatic one. */
  floor: number;
  reduceOnly: boolean;
  /** An operator closure on top of the schedule. */
  halted: boolean;
  /** Recent mids with their stamps, for the stress window. */
  window: { t: number; mid: Fixed }[];
  rand: () => number;
  /** A one-off move to apply at the next step, in basis points. */
  shockBps: number;
}

export interface Holding {
  qty: Fixed;
  entry: Fixed;
  /** When the position opened, as the engine's hold clock moves it (`holding_fee::opened_after`). */
  openedAt: number;
}

export interface PendingDeposit {
  amount: Fixed;
  readyAt: number;
}

export interface AccountState {
  balance: Fixed;
  pending: PendingDeposit[];
  positions: Map<MarketId, Holding>;
  orders: Map<OrderId, RestingOrder>;
  /** Each position's take profit and stop loss, or from V96 its trailing stop, by market; a market with none has no entry. */
  levels: Map<MarketId, Levels>;
  /** The best index price each trailing stop has seen since it attached, by market, from V96: the highest for a long, the lowest for a short. */
  trailBest: Map<MarketId, Fixed>;
  nextNonce: number;
  /** The last withdrawal approval nonce issued: one counter per account, starting at 1, never reused. */
  approvalNonce: number;
  eligibility: EligibilityClass | null;
  /** The account's counted volume and the notional waiting to count, which its tier reads. */
  volume: VolumeBook;
}

export interface QueueEntry {
  account: string;
  amount: Fixed;
  remaining: Fixed;
  requestedSeq: number;
}

/** A session key registered for an account, as the engine's V41 rules hold it: live until `expiresAt`, dead once revoked. Its request-nonce sequence lives apart in `MockState.sessionKeyNonces`, so it stays spent whatever the registration does, as the engine's `request_nonces` does. */
export interface MockSessionKey {
  expiresAt: number;
  revoked: boolean;
}

/** An event with its cursor: the command's seq and the event's index among that command's events. */
export interface HistoryItem {
  cursor: string;
  seq: number;
  index: number;
  ts: number;
  event: EngineEvent;
}

export type Listener = (message: StreamMessage) => void;

/** The house's starting capital, in dollars. */
export const HOUSE_CAPITAL = fixedFromInt(20_000_000);
/** How long a deposit is unfinalised before the node credits it, in milliseconds. */
export const FINALITY_MS = 6_000;
/**
 * The mock's checkpoint cadence: one checkpoint per this many sequenced commands, mirroring the
 * node's `checkpoint_every`. The mock compresses days into seconds, so the cadence is compressed
 * too; the engine's own is its config's.
 */
export const CHECKPOINT_EVERY = 50;
/**
 * The protocol version the mock states: V107, which its binary options ship in. It does not model V104's option series, which
 * nothing trades, V105's close-out scoring or V106's margin discount by volume tier, and its binaries keep these shortcuts:
 * prices from the simulation's own volatility on a table of the normal distribution, with a flat one-cent floor; no cap on an
 * expiry's worst settlement; no bet valued in the house's NAV or the vault's exit; and no bet sold back in a close-out.
 */
export const MOCK_PROTOCOL = 107;
const LOG_LIMIT = 1_000;

/** The volume tiers the mock mirrors from the engine's production genesis (`config/production-genesis.toml`): the counted volume that reaches each, the best-price share, the margin floor, and the resting-order limit and request rate, and from V68 the fee and financing discounts and the emissions boost. */
const LAUNCH_VOLUME_TIERS: VolumeTierWire[] = [
  { threshold: "0", day_divisor: 1, best_price_share_bps: 2500, margin_floor_bps: 500, max_resting_orders: 25, requests_per_second: 2 },
  { threshold: "1000000", day_divisor: 2, best_price_share_bps: 5000, margin_floor_bps: 200, max_resting_orders: 50, requests_per_second: 5, emissions_boost_bps: 1000 },
  { threshold: "25000000", day_divisor: 5, best_price_share_bps: 10000, max_resting_orders: 100, requests_per_second: 10, fee_discount_bps: 1000, financing_discount_bps: 1000, emissions_boost_bps: 2500 },
  { threshold: "250000000", day_divisor: 10, best_price_share_bps: 25000, max_resting_orders: 250, requests_per_second: 20, fee_discount_bps: 2000, financing_discount_bps: 2000, emissions_boost_bps: 5000 },
];

/**
 * The offset grid of the engine's dev genesis (`config/dev.toml`, a labelled test fixture): BTC-USD and ETH-USD moving with a common
 * factor, ETH-USD 1.25 times as far, each also 0.2% on its own, and matched exposure keeping at least half its bands.
 */
const DEV_GRID: PortfolioGridWire = {
  groups: [{
    name: "crypto", floor_share_bps: 5000, max_floor_share_bps: 10000,
    members: [
      { market: 1, loading: "1", residual_shock_bps: 20, max_residual_shock_bps: 80 },
      { market: 2, loading: "1.25", residual_shock_bps: 20, max_residual_shock_bps: 80 },
    ],
  }],
};

/** The launch parameters the mock mirrors from the engine's dev genesis (`config/dev.toml`): solvency, its three stress levels, the fee's hold curve and the offset grid. */
const LAUNCH_PARAMS: HouseParams = {
  profitFeeBps: 1000,
  closeoutLevelBps: 5000,
  totalCapBps: 20000,
  totalCapFloor: fixedFromInt(2_000_000),
  stressLevels: [
    { size_spread_multiplier_bps: 10_000, min_spread_bps: 0 },
    { size_spread_multiplier_bps: 20_000, min_spread_bps: 2 },
    { size_spread_multiplier_bps: 40_000, min_spread_bps: 10 },
  ],
  profitFeeCurve: [...LAUNCH_CURVE],
  volumeTiers: LAUNCH_VOLUME_TIERS,
  portfolioGrid: DEV_GRID,
  seq: null,
};

/** The highest stress level the mock's parameters list. */
export const MAX_STRESS = LAUNCH_PARAMS.stressLevels.length - 1;

export class MockState {
  now: number;
  seq = 0;
  nextOrderId = 1;
  region: Region = "allowed";
  /** While set, `advance` publishes no `prices` commands: the demo backstory keeps the log to what happened. */
  quietPrices = false;
  houseCash: Fixed = HOUSE_CAPITAL;
  vaultLiquidity: Fixed = 0n;
  /** The solvency parameters in force; the mock changes none, as the operator's key signs none here. */
  readonly params: HouseParams = LAUNCH_PARAMS;
  readonly markets = new Map<MarketId, MarketRuntime>();
  readonly accounts = new Map<string, AccountState>();
  /** Every account a deposit has credited, as the engine's `accounts` map membership means: referenced accounts are not credited. */
  readonly credited = new Set<string>();
  /** Every account's session keys by lowercase address, as `engine_core::session_keys` holds them. */
  readonly sessionKeys = new Map<string, Map<string, MockSessionKey>>();
  /** Every session key's next request nonce, spent for good as the engine's `request_nonces` holds it. */
  readonly sessionKeyNonces = new Map<string, number>();
  readonly queue: QueueEntry[] = [];
  readonly log: StreamMessage[] = [];
  readonly history = new Map<string, HistoryItem[]>();
  readonly listeners = new Set<Listener>();
  /**
   * MONKEY emissions, as the engine, the minter and the vault hold them: the open period's per-account gross
   * realised losses, each account's cumulative entitlement in base units, what the simulated
   * minter has minted (`emissionsClaimed`), and the seq of the vault's latest posted checkpoint,
   * which the mock's entitlement proofs are taken against.
   */
  emission: { period: number; results: Map<string, { address: string; losses: Fixed; writtenOff: Fixed }> };
  readonly entitledMonkey = new Map<string, bigint>();
  readonly claimedMonkey = new Map<string, bigint>();
  postedSeq = 0;
  /** What the MONKEY and Staking pages read: stakers, the feed, closed epochs and periods. */
  readonly monkey: MockMonkey;
  readonly operators: MockOperators;
  /** The vote contract and what the node mirrors of it, anchored where the node's clock starts. */
  governance: MockGovernance;
  /** The senior notes: their terms, holdings and redemption queue. */
  readonly notes: MockNotes;
  /** The owners' sub-accounts, from V94. */
  readonly subAccounts = new MockSubAccounts();
  /** The binary options, from V107: the strikes listed, their settlement windows and every holding. */
  readonly binaries = new MockBinaries();

  /** Where the rotation's set times are counted from: the node's clock start, which a demo's backstory begins before. */
  rotationFromMs: number;
  /** Where the mock's history begins: its clock's start, which a demo's backstory plays from. */
  readonly historyFromMs: number;

  /** Starts at `startMs` with every market at its starting index; open per its schedule. */
  constructor(startMs: number) {
    this.rotationFromMs = startMs;
    this.historyFromMs = startMs;
    this.now = startMs;
    this.monkey = new MockMonkey(startMs);
    this.operators = new MockOperators(startMs);
    this.governance = new MockGovernance(startMs, this.operators.candidates);
    this.notes = new MockNotes(startMs);
    this.emission = { period: this.monkey.periodAt(startMs), results: new Map() };
    for (const listed of MARKETS) {
      this.markets.set(listed.spec.id, {
        listed,
        mid: listed.sim.start,
        open: isOpen(listed.spec.schedule, startMs),
        stress: 0,
        floor: 0,
        reduceOnly: false,
        halted: false,
        window: [{ t: startMs, mid: listed.sim.start }],
        rand: mulberry32(SEED + listed.spec.id),
        shockBps: 0,
      });
    }
  }

  /** The account's state, created empty on first reference. */
  account(address: string): AccountState {
    const key = address.toLowerCase();
    let state = this.accounts.get(key);
    if (!state) {
      state = { balance: 0n, pending: [], positions: new Map(), orders: new Map(), levels: new Map(), trailBest: new Map(), nextNonce: 0, approvalNonce: 0, eligibility: null, volume: newBook() };
      this.accounts.set(key, state);
    }
    return state;
  }

  /**
   * Sequences one command with its events: stamps it, appends it to the log, indexes the events
   * that name an account, and delivers it to every subscriber.
   */
  emit(cmd: EngineCommand, events: EngineEvent[]): StreamMessage {
    this.seq += 1;
    const message: StreamMessage = { offset: `${this.seq}:0`, type: "command", seq: this.seq, ts: this.now, cmd, events };
    this.log.push(message);
    if (this.log.length > LOG_LIMIT) this.log.shift();
    events.forEach((event, index) => {
      if ("account" in event && event.account !== null) {
        const key = event.account.toLowerCase();
        const items = this.history.get(key) ?? [];
        items.push({ cursor: `${message.seq}:${index}`, seq: message.seq, index, ts: this.now, event });
        this.history.set(key, items);
      }
    });
    for (const listener of this.listeners) listener(message);
    return message;
  }
}
