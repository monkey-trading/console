/** The interface the console talks to an engine node through: the in-browser mock or the live client. */

import type { AttestationStatus, FeedStatus } from "./attestation";
import type { BinariesView } from "./binary-types";
import type { EmissionSchedule } from "./emission-schedule";
import type { EntitlementProof } from "./emissions";
import type { QueueTotals } from "../house";
import type { HouseState } from "./house-state";
import type { ScanBudget, ScannedMark } from "./live-marks";
import type { SessionRule } from "./mark-session";
import type { QuoteRequest } from "./live-stream";
import type { DeploymentReads, VaultFacts } from "./registry";
import type { StatusNotice } from "./notice-types";
import type { NotesRequest, NotesView } from "./notes-types";
import type { SubAccountRoutes } from "./sub-account-types";
import type { OrderPreviewRequest, OrderPreviewWire } from "./portfolio-types";
import type { ServerRead } from "./status-types";
import type { SignerFloor } from "./signer-naming";
import type { StatsReads } from "./stats-types";
import type { MultiOrderRequest, MultiPreviewRequest, MultiPreviewWire } from "./multi-types";
import type { AccountView, Address, Attestation, CancelAllRequest, CancelRequest, CloseAllRequest, EligibilityRequest, EligibilityView, HistoryPage, HouseView, OcoRequest, OrderRequest, PayoutsPage, PositionLevelsRequest, PriceRules, Reject, SessionKeyRequest, SessionKeyRevocationRequest, SignedWithdrawal, StreamMessage, WithdrawalPage, WithdrawalRequest, MarketId, MarketQuote, MarketView } from "./types";
import type { MarkPage, MarkResolution } from "./mark-types";

/** What a 429 for an account over its volume tier's request rate names: the tier and the requests a second it admits. */
export interface TierRateLimit {
  tier: number;
  requestsPerSecond: number;
}

/**
 * An error response from the node: the HTTP status and the `{ "error": … }` message, plus the typed
 * refusal when the engine rejected a sequenced command.
 */
export class EngineError extends Error {
  readonly status: number;
  readonly reject: Reject | null;
  /** Set on a 429 that names the account's volume tier; null on every other error. */
  tierLimit: TierRateLimit | null = null;
  /** Set on a 503 that carries a whole-second `Retry-After`, in milliseconds; null on every other error. */
  retryAfterMs: number | null = null;
  /** Set on a refusal of the screening step before the log: every screening slot in use (503), or a copy of the request still being screened (409); null on every other error. */
  screening: "busy" | "duplicate" | null = null;
  /** Set on a 409 that says the request was refused with no reason and used no nonce, so the same signed request may be sent again; false on every other error. */
  sendAgain = false;

  constructor(status: number, message: string, reject: Reject | null = null, options?: ErrorOptions) {
    super(message, options);
    this.name = "EngineError";
    this.status = status;
    this.reject = reject;
  }
}

/** What a sequenced action returns: the events its command produced, in log order. */
export interface ActionResult {
  seq: number;
  events: StreamMessage["events"];
}

/** Unsubscribes from the stream. */
export type Unsubscribe = () => void;

/** What a client reports about its trust in the node, whether its feed is arriving, and why it dropped the stream. */
export type ClientEvent =
  | { type: "attestation"; status: AttestationStatus }
  /**
   * `time` is the signed time of the frame that made the feed live, so the store can advance the node clock before it reads, or, as the
   * feed goes stale, of the last frame a chain point confirmed, or the device's time before one, which the store's clock goes back to.
   */
  | { type: "feed"; status: FeedStatus; time?: number }
  /** The node's answers now come from another enclave address than before. */
  | { type: "enclave" }
  /** The highest signer `signerNamed` gives has risen, or a second key was named at its epoch, as a read that named it ended or a signer was put to the client (monkey-trading/console#377, #381). */
  | { type: "signer" }
  /** Why the stream was dropped, written for the user. */
  | { type: "problem"; reason: string }
  /**
   * Log messages the stream showed that no chain point confirmed and no later connection sent again, by offset: what they showed is withdrawn.
   * `fromMs` is the earliest sequenced time a command among them carries, null when none is a command.
   */
  | { type: "unconfirmed"; offsets: readonly string[]; fromMs: number | null }
  /** A signed checkpoint the stream carried: the vault is about to be posted its root. */
  | { type: "checkpoint"; seq: number }
  /** An executable quote for the account the console asked about. */
  | { type: "quote"; quote: MarketQuote }
  /** The node refused the quote request, such as for an account it has never credited. */
  | { type: "quote_error"; error: string }
  /** A signed withdrawal authorization the stream carried, for any account. */
  | { type: "withdrawal"; withdrawal: SignedWithdrawal }
  /** What the server says of its own operating state, or null when nothing current is known (monkey-trading/console#398). */
  | { type: "server"; server: ServerRead | null }
  /** The operator's status notice in force, or null once it is cleared (monkey-trading/console#446). */
  | { type: "notice"; notice: StatusNotice | null };

/**
 * Whether a client checks the signatures on the node's answers: `checked` for a live client, `none`
 * for the mock, which has none.
 */
export type SignatureChecks = "checked" | "none";

/** The senior notes' routes (from V95); each rejects with a 404 `EngineError` from a node that predates them. */
export interface NotesRoutes {
  /** `GET /v1/notes`: the terms, totals, capacity and redemption queue. */
  view(): Promise<NotesView>;
  /** `POST /v1/notes/subscribe`: the events name `notes_subscribed`, or a `notes_rejected` refusal. */
  subscribe(request: NotesRequest): Promise<ActionResult>;
  /** `POST /v1/notes/redeem`: the events name `notes_redemption_queued`, or a `notes_rejected` refusal. */
  redeem(request: NotesRequest): Promise<ActionResult>;
}

/**
 * The engine node's client API. Reads mirror `GET /v1/…`, actions mirror the signed `POST /v1/…`
 * routes, and `subscribe` mirrors the resumable WebSocket at `/v1/stream`.
 * Error cases (every method):
 * - the node refuses the request: rejects with an `EngineError` carrying the status and message
 * - a live client receives an answer that is unsigned or does not verify: rejects with an `UntrustedError`, and the answer is not shown
 * - a live client's last gate stops a signed action before it leaves the page: rejects with a `NotSentError`
 */
export interface EngineClient {
  readonly signatures: SignatureChecks;
  /** The custody chain and vault every signature names. */
  readonly deployment: { chainId: number; vault: string };
  /** The log head seq of the node's last signed answer; null before the first answer that names one. */
  readonly headSeq: number | null;
  attestation(): Promise<Attestation>;
  /** Judges the node's attestation; a live client does so again whenever the enclave changes. */
  verify(): Promise<AttestationStatus>;
  /**
   * The connected wallet's chain reads, or null: a live client checks the vault's current release
   * and signer through them, and judges the node again when a wallet arrives, resolving once it has.
   */
  readChainThrough(chain: DeploymentReads | null): Promise<void>;
  /**
   * What the vault says now, read by the caller through `chain`: a live client judges the node again
   * if that signer is not the enclave it trusts, or if it has never read the vault. An answer through
   * any wallet but the one it reads through now is dropped.
   */
  heedVault(facts: VaultFacts, chain: DeploymentReads): Promise<void>;
  /** The highest signer epoch named by the node's signed `GET /v1/operator` answers or by a signer put to the client, with the key named at it, none once two were; null before one was, and always null from the mock. */
  signerNamed(): Readonly<SignerFloor> | null;
  /**
   * Another node's signed word names `signer` at its epoch, or two keys at it: a live client judges the enclave it trusts as it judges the node's own word,
   * so that enclave loses its verdict, read-only or not, and its answers and stream are refused, if the key named at the highest epoch is not it.
   */
  heedSigner(signer: Readonly<SignerFloor>): void;
  /**
   * The highest signer the visit heard before this client's node was in use, or two keys at its epoch: a live client judges the node's later checks
   * against it as against the node's own word, and leaves the enclave it trusts now, which its own check judged, its verdict.
   */
  holdSigner(floor: Readonly<SignerFloor>): void;
  /** Reports each change of attestation status and of the feed, and what the server says of its state and the operator's notice. */
  watch(listener: (event: ClientEvent) => void): Unsubscribe;
  markets(): Promise<MarketView[]>;
  house(): Promise<HouseView>;
  /**
   * The dashboard's reads: positions by close-out price, series, and the MONKEY totals. Each rejects
   * with a 404 `EngineError` from a node that predates the route, and `positions` with a 503 until
   * the node's first scan.
   */
  readonly stats: StatsReads;
  /** The senior notes' reads and requests. */
  readonly notes: NotesRoutes;
  /** The owner's sub-account requests, from V94. */
  readonly subAccounts: SubAccountRoutes;
  /** From V107, `GET /v1/binaries`: each underlying's listed bets with their prices and capacity; rejects with a 404 `EngineError` from a node that predates the route. */
  binaries(): Promise<BinariesView>;
  /**
   * The house's latest `set_params` and checkpoint from `GET /v1/house/state`, kept at least as new
   * as the stream's; null from a node that predates the route.
   */
  houseState(): Promise<HouseState | null>;
  /** The protocol version the node's log runs, as `GET /v1/benchmarks` states it (`v79` is 79); null from a node that predates the route or states none. */
  protocolVersion(): Promise<number | null>;
  /** The public FIFO withdrawal queue's size, walked to its end within a page cap. */
  withdrawalTotals(): Promise<QueueTotals>;
  /** Rejects with a 404 `EngineError` for an account the engine has never credited. */
  account(address: Address): Promise<AccountView>;
  /**
   * Whether the node serves the caller's region; rejects with a 403 access `EngineError` if not.
   * The engine has no such route, since it screens each action as it is sequenced, so a live client
   * derives the answer from the node's refusals, or the node offers a probe (an open decision).
   */
  accessProbe(): Promise<void>;
  /** The account's next nonce, and the node's signed time of the answer where the client checks signatures. */
  nonce(address: Address): Promise<{ next_nonce: number; time_ms?: number }>;
  eligibility(address: Address): Promise<EligibilityView>;
  /** The account's cumulative MONKEY entitlement with its proof against the node's last posted root; null when the engine holds none for it. */
  emissions(address: Address): Promise<EntitlementProof | null>;
  /** `GET /v1/accounts/{address}/exit`, as JSON still to be read as a proof: every proof the account exits the vault with, at the node's newest checkpoint; null before the first checkpoint that holds them (404). */
  exitProof(address: Address): Promise<unknown>;
  attestEligibility(request: EligibilityRequest): Promise<ActionResult>;
  placeOrder(request: OrderRequest): Promise<ActionResult>;
  cancelOrder(request: CancelRequest): Promise<ActionResult>;
  /**
   * Rests two limit or stop orders in one market on one signature and one nonce (from V99): one `order_accepted` each, or a lone
   * `order_rejected` naming the leg it refuses by `client_id` (0 for a refusal of the whole request). A fill of either leg cancels the other as `linked`.
   * A node that predates the route answers 404.
   */
  placeOco(request: OcoRequest): Promise<ActionResult>;
  /**
   * Places two to ten market orders in distinct markets on one signature and one nonce, all filled or none (from V101): `multi_order_accepted`
   * then one `fill` a leg, or a lone `multi_order_rejected` naming the leg it concerns. A node that predates the route answers 404.
   */
  placeMulti(request: MultiOrderRequest): Promise<ActionResult>;
  /** From V101, what a multi-leg order would do now: each leg's price, the account's equity and requirements after all of them, and why it would be refused. A node that predates the route answers 404. */
  previewMulti(request: MultiPreviewRequest): Promise<MultiPreviewWire>;
  /**
   * Cancels every resting order of the account on one signature and one nonce (from V44): one
   * `order_cancelled` apiece, none when nothing rests, or a lone `order_rejected` (`client_id` 0)
   * for a refusal of the request. A node that predates the route answers 404.
   */
  cancelAll(request: CancelAllRequest): Promise<ActionResult>;
  /**
   * Closes the whole position in each listed market on one signature and one nonce (from V44),
   * in list order. An entry's rejection is the `order_rejected` a single order would get, with its
   * list index as `client_id`; a refusal of the whole request is a lone `order_rejected` with
   * `client_id` 0. A node that predates the route answers 404.
   */
  closeAll(request: CloseAllRequest): Promise<ActionResult>;
  /**
   * Sets, moves or removes the take profit and stop loss of the account's position in one market on one
   * signature (from V79): the position takes exactly the levels named. `position_levels_set`, or a lone
   * `order_rejected` (`client_id` 0) for a refusal. A node that predates the route answers 404.
   */
  setPositionLevels(request: PositionLevelsRequest): Promise<ActionResult>;
  /**
   * From V84, what a market order of exactly `request.qty` would do now, from the pricing and checks a fill runs: its fill, the
   * account's equity and requirements after it, and why it would be refused. Rejects with a 404 `EngineError` for an account
   * never credited and from a node that predates the route.
   */
  preview(request: OrderPreviewRequest): Promise<OrderPreviewWire>;
  withdraw(request: WithdrawalRequest): Promise<ActionResult>;
  /** Registers the account's session key (monkey-trading/console#68); the events name `session_key_registered`, or a `session_key_rejected` refusal. */
  registerSessionKey(request: SessionKeyRequest): Promise<ActionResult>;
  /** Revokes the account's session key; the events name `session_key_revoked`, or a `session_key_rejected` refusal. */
  revokeSessionKey(request: SessionKeyRevocationRequest): Promise<ActionResult>;
  /** Asks for a fresh authorization of payout `nonce`, whose last one expired at `replacesExpiresAt` (0 if none); it arrives on the stream. */
  reissue(account: Address, nonce: number, body: { replaces_expires_at: number; signature: string }): Promise<void>;
  /**
   * One page of the account's unpaid approvals with their latest authorizations, from nonce `after`
   * on (exclusive); rejects with a 404 `EngineError` from a node that predates the route.
   */
  payouts(account: Address, page: { limit: number; after?: number }): Promise<PayoutsPage>;
  /**
   * Reads the log from seq `fromSeq` for the index marks the chart's archive scan backfills with,
   * stopping at the head or `budget`, and resolving with the marks kept even when the read stopped
   * short. `sessions` holds each market's session rule, which drops quotes the engine rejects
   * outside an open session. A client whose node holds no log to scan answers none.
   */
  scanMarks(fromSeq: number, budget: ScanBudget, rules: Readonly<Record<number, PriceRules>>, sessions: Readonly<Record<number, SessionRule>>, dead?: () => boolean): Promise<ScannedMark[]>;
  /**
   * One page of the market's index-mark history for `resolution` in `[fromMs, toMs]`, as
   * `GET /v1/markets/{id}/marks` serves it: the chart's primary history, which a 404 — a node that
   * predates the route — replaces with the archive scan.
   */
  marks(market: MarketId, resolution: MarkResolution, fromMs: number, toMs: number): Promise<MarkPage>;
  /** Asks for the account's executable quotes in up to four markets, or for none; they arrive through `watch`. */
  quotes(request: QuoteRequest | null): void;
  withdrawalQueue(address: Address): Promise<WithdrawalPage>;
  /** The emission schedule from `GET /v1/monkey`; null from a node that predates the route (404) or reports none. */
  emissionSchedule(): Promise<EmissionSchedule | null>;
  /** `kind` keeps only events of that `type`, as the node's `kind` query does. */
  history(address: Address, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage>;
  /** Starts at the live end of the log and delivers each message once, as it is shown, before a chain point may have confirmed it. */
  subscribe(onMessage: (message: StreamMessage) => void): Unsubscribe;
  /**
   * Delivers each command once a chain point has confirmed it, for what acts on a message or keeps what it says. Absent from a client
   * whose every message is final as it is shown, the mock's, which `subscribeConfirmed` serves from `subscribe`.
   */
  subscribeConfirmed?(onMessage: (message: StreamMessage) => void): Unsubscribe;
  /** The sequenced time of the newest command a chain point has confirmed, 0 before one; absent where `subscribeConfirmed` is. */
  confirmedMs?(): number;
  /** The log messages shown that no chain point has confirmed yet, and the earliest time a command among them was shown at. */
  unconfirmed?(): { offsets: string[]; fromMs: number | null };
}

/**
 * Follows `client`'s confirmed commands: what may act on a message, or keep what it says where no later read can take it back, takes
 * them here, never from `subscribe`.
 */
export function subscribeConfirmed(client: Pick<EngineClient, "subscribe" | "subscribeConfirmed">, onMessage: (message: StreamMessage) => void): Unsubscribe {
  return client.subscribeConfirmed?.(onMessage) ?? client.subscribe(onMessage);
}
