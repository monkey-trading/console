/**
 * The engine node's REST and stream shapes as the console uses them, field for field as
 * `crates/node/src/api` and `crates/core/src` serialize them: amounts are decimal strings,
 * identifiers numbers, and every enum is snake_case.
 */

import type { SubAccountRejectWire } from "./sub-account-types";
import type { AccessReject } from "./access-types";
import type { EngineEvent } from "./event-types";
export type { EngineEvent } from "./event-types";
export type { AccountView } from "./account-types";
import type { HouseScanView } from "./stats-types";
import type { CurvePoint, MarketPricing, SpreadTier, StressLevel } from "./pricing-types";
import type { VolumeTierWire } from "./volume-types";
export type { VolumeTierWire } from "./volume-types";
import type { GuaranteedStopSpecWire, LevelReject } from "./level-types";
import type { NotesReject } from "./notes-types";
import type { BinaryReject } from "./binary-types";
import type { PortfolioGridWire } from "./portfolio-types";
export type { GuaranteedStopSpecWire, LevelEvent, LevelKind, LevelReject, LevelsRemovedReason, PositionLevelsRequest, PositionLevelsWire } from "./level-types";
export type { Fill } from "./fill-types";
export type { CloseFee, CurvePoint, ListingNotice, ListingNotices, MarketPricing, SpreadTier, StressLevel } from "./pricing-types";

export type Address = string;
export type MarketId = number;
export type OrderId = number;
export type Side = "buy" | "sell";

export type AssetClass = "fx" | "index" | "commodity" | "equity" | "crypto";

export interface Tier { up_to: string | null; bps: number }

import type { Schedule } from "./schedule-types";
export type { LocalPeriod, Schedule, Window } from "./schedule-types";

/** A futures contract a market prices from, in roll order; `from` is when the index rolls onto it, as the wire's RFC 3339 timestamp. */
export interface FuturesContract { contract: string; from: string }

/** A market's index rules, as `GET /v1/markets` lists them (`engine_core::market::PriceRules`). */
export interface PriceRules {
  max_age_ms: number;
  max_divergence_bps: number;
  min_sources: number;
}

/** One row of `GET /v1/markets`: the market's spec with its live state. */
export interface MarketView {
  id: MarketId;
  symbol: string;
  asset_class: AssetClass;
  schedule: Schedule;
  margin_tiers: Tier[];
  spread_tiers: SpreadTier[];
  price_rules: PriceRules;
  /** From V21, the futures contracts the market prices from, in roll order; absent for a market priced from spot quotes. */
  contracts?: FuturesContract[];
  /** Unless USD, the quote currency and the FX market whose index converts it; absent for USD listings. */
  quote_currency?: { currency: "eur" | "gbp" | "jpy"; fx_market: MarketId };
  max_slippage_bps: number;
  house_cap_bps: number;
  /** From V6, the least the market cap may be, in USD notional; absent on the wire when zero (`engine_core::market::MarketSpec`). */
  house_cap_floor?: string;
  min_order_notional: string;
  open: boolean;
  reduce_only: boolean;
  /** The last index mark, kept while the market has no price; `pricing` says whether it has one now. */
  mark: string | null;
  /** How the market is priced now; absent from a node that predates it, and from the mock. */
  pricing?: MarketPricing;
  /** The FX index a market quoted in another currency is valued at; null or absent for USD markets and before its first price. */
  fx_mark?: string | null;
  stress_level: number;
  /** From V60, for a market with a weekend margin, when it applies: from `from` until `reopen`, with the least rate each margin band charges meanwhile. */
  weekend_margin?: { weekend_margin_bps: number; from: number; close: number; reopen: number };
  /** From V79, how far beyond its reference price a take profit or stop loss must lie, in bps; absent before V79, where a position takes no levels. */
  min_level_distance_bps?: number;
  /** From V97, present only for a market that offers guaranteed stops. */
  guaranteed_stop?: GuaranteedStopSpecWire;
}

/** `GET /v1/house`. */
export interface HouseView extends HouseScanView {
  cash: string;
  nav: string;
  gross_exposure: string;
}

export interface Position {
  qty: string;
  entry: string;
}

/** Tagged by `kind`, as the engine serializes it. */
export type OrderKind =
  | { kind: "market"; quoted: string; max_slippage_bps?: number }
  | { kind: "limit"; price: string }
  | { kind: "stop"; price: string };

export interface RestingOrder {
  order_id: OrderId;
  client_id: number;
  market: MarketId;
  side: Side;
  qty: string;
  kind: OrderKind;
  reduce_only: boolean;
  /** From V79, the levels an entry order's fill attaches to its position. */
  take_profit?: string;
  stop_loss?: string;
  /** From V96, the trailing stop an entry order's fill attaches, in bps, in place of a stop loss. */
  trail_bps?: number;
  /** From V99, the order id of the other leg of the pair this order rests with. */
  link?: OrderId;
}

/** The account's signature, nonce, and expiry. */
export interface RequestAuth {
  nonce: number;
  expires_at: number;
  signature: string;
}

export interface OrderRequest {
  account: Address;
  client_id: number;
  market: MarketId;
  side: Side;
  qty: string;
  kind: OrderKind;
  reduce_only?: boolean;
  /** From V79, the levels the position the order leaves on its side takes, each in place of its own. */
  take_profit?: string;
  stop_loss?: string;
  /** From V96, a trailing stop in place of `stop_loss`: its distance in bps. */
  trail_bps?: number;
  /** From V97, whether the stop loss the order names is guaranteed. */
  guaranteed_stop?: boolean;
  auth?: RequestAuth;
}

export interface CancelRequest {
  account: Address;
  order_id: OrderId;
  auth?: RequestAuth;
}

export interface WithdrawalRequest {
  account: Address;
  amount: string;
  auth?: RequestAuth;
}

/** `POST /v1/session-keys`: the account's authorization of `session_key` to trade until `expires_at` (Unix ms). */
export interface SessionKeyRequest {
  account: Address;
  session_key: Address;
  expires_at: number;
  auth: RequestAuth;
}

/** `DELETE /v1/session-keys`: the account's revocation of `session_key`. */
export interface SessionKeyRevocationRequest {
  account: Address;
  session_key: Address;
  auth: RequestAuth;
}

export type EligibilityClass = "professional" | "eligible_client";

export interface EligibilityRequest {
  account: Address;
  class: EligibilityClass;
  auth: RequestAuth;
}

/** `GET /v1/accounts/{address}/eligibility`. */
export interface EligibilityView {
  class: EligibilityClass | null;
  statement: string | null;
}

/** Tagged by `kind`, as the engine serializes it. */
export type Reject =
  | { kind: "access"; reason: AccessReject }
  | { kind: "market_closed" }
  | { kind: "reduce_only" }
  | { kind: "no_price" }
  | { kind: "unknown_market" }
  | { kind: "unknown_order" }
  | { kind: "invalid_order"; reason: string }
  | { kind: "invalid_amount" }
  | { kind: "slippage"; quoted: string; live: string; slippage_bps: number }
  | { kind: "insufficient_margin"; equity: string; required: string }
  /** From V60, a fill that adds risk while a market's weekend margin applies and would leave equity below the requirement with it. */
  | { kind: "weekend_margin"; equity: string; required: string }
  | { kind: "insufficient_funds"; available: string }
  | { kind: "house_capacity" }
  /** A limit or stop order from an account already resting `max`, the parameters' cap. */
  | { kind: "too_many_orders"; max: number }
  /** From V66, a limit or stop order from an account already resting `max`, the limit of its volume tier `tier`. */
  | { kind: "tier_order_limit"; tier: number; max: number }
  /** From V40, a reversal whose spread is over its market's close-spread ceiling: a reduce-only close still fills. */
  | { kind: "close_spread_ceiling"; ceiling_bps: number }
  | { kind: "invalid_signature" }
  | { kind: "missing_signature" }
  | { kind: "invalid_nonce"; expected: number }
  | { kind: "payout_unavailable" }
  | { kind: "session_key_scope" }
  | { kind: "invalid_session_key" }
  | { kind: "session_key_unsupported" }
  | { kind: "expired"; expires_at: number }
  | { kind: "expiry_too_far"; latest: number }
  /** From V123, a request signed by a session key that was revoked, logged with its nonce used; before it, a 401. */
  | { kind: "session_key_revoked" }
  /** From V123, a request signed by a session key whose own expiry `expires_at` had passed; before it, a 401. */
  | { kind: "session_key_expired"; expires_at: number }
  | { kind: "too_many_session_keys"; max: number }
  /** A cancel-all or close-all sequenced before the node's protocol reached V44; it used no nonce. */
  | { kind: "batch_unsupported" }
  | SubAccountRejectWire
  /** A pair of linked orders sequenced before the node's protocol reached V99; it used no nonce. */
  | { kind: "oco_unsupported" }
  | LevelReject
  | NotesReject
  /** From V107: a bet the binary rules refuse. */
  | BinaryReject;

/** The listing fields of an `AdminCommand::UpsertMarket` as the log serializes them; the optional ones are absent in entries older than the fields. */
export interface UpsertMarket {
  id?: MarketId;
  price_rules?: PriceRules;
  schedule?: Schedule;
  /** From V21; a non-empty list prices the market from futures. */
  contracts?: FuturesContract[];
  asset_class?: string;
  /** Unless USD, the quote currency, which makes the market FX-dependent. */
  quote_currency?: { currency: "eur" | "gbp" | "jpy"; fx_market: MarketId };
}

export interface SourceQuote {
  source: string;
  mid: string;
  ts: number;
  /** From V21, the futures contract quoted; absent for a spot market's quotes. */
  contract?: string;
}

/** A sequenced command, tagged by `type` as the engine's `Command` is; only the ones the console reads. */
export type EngineCommand =
  | { type: "prices"; market: MarketId; quotes: SourceQuote[] }
  | { type: "tick" }
  | ({ type: "admin"; action?: string } & UpsertMarket)
  | { type: "signed_admin"; command?: { action?: string } & UpsertMarket }
  | { type: "place_order" | "access_place_oco" | "access_place_multi" | "access_open_sub_account" | "access_transfer_funds" | "cancel_order" | "cancel_all" | "close_all" | "withdraw" | "deposit" | "attest_eligibility" | "register_session_key" | "revoke_session_key" | "access_set_position_levels" | "access_subscribe_notes" | "access_redeem_notes" };

/** The `set_params` fields of an `AdminCommand::SetParams` as the log serializes them, flat beside `action`. */
export interface SetParams {
  profit_fee_bps: number;
  closeout_level_bps: number;
  house_total_cap_bps: number;
  /** The total cap's dollar floor, a decimal string as every `Fixed` on the wire. */
  house_total_cap_floor: string;
  stress_levels?: StressLevel[];
  /** From V55, the hold curve the profit fee falls along; absent while empty. */
  profit_fee_curve?: CurvePoint[];
  /** From V59, the volume tiers; the margin floors, order limits and request rates are from V64 and V66. */
  volume_tiers?: VolumeTierWire[];
  /** From V81, the offset groups portfolio margin reads; absent while it names none. */ portfolio_grid?: PortfolioGridWire;
}

/** One message of the WebSocket stream at `/v1/stream`: a sequenced command with its events. */
export interface StreamMessage {
  offset: string;
  type: "command";
  seq: number;
  ts: number;
  cmd: EngineCommand;
  events: EngineEvent[];
}

/** `GET /v1/attestation`. */
export interface Attestation {
  provider: string;
  enclave_address: string;
  config_sha256: string;
  tls_public_key_sha256: string;
  bundle: string;
  report_data: string;
  quote: string;
}

/** An account event with where it sits in the log: `cursor` is `<seq>:<index>`, as the node serializes it. */
export type HistoryEvent = EngineEvent & { cursor: string; ts: number };

/** `GET /v1/accounts/{address}/history`, newest first; `next` is the `before` of the next page. */
export interface HistoryPage {
  events: HistoryEvent[];
  next: string | null;
  retained_from_ms: number | null; // when the served history begins, in ms: older events are not served; null while none is held
}
export type { CancelAllRequest, CloseAllRequest, CloseEntry } from "./batch-types";
export type { OcoLeg, OcoRequest } from "./pair-types";
export type { PayoutEntry, PayoutsPage, QueuedWithdrawal, SignedWithdrawal, WithdrawalAuthorization, WithdrawalPage } from "./withdrawal-types";
export type { MarketQuote, QuoteStep } from "./quote-types";
