/** An in-browser engine node that answers as the real node's REST and stream routes do. */

import { checkAttestation, type AttestationStatus } from "../engine/attestation";
import { EngineError, type ActionResult, type ClientEvent, type EngineClient, type NotesRoutes, type SignatureChecks, type Unsubscribe } from "../engine/client";
import type { EmissionSchedule } from "../engine/emission-schedule";
import type { EntitlementProof } from "../engine/emissions";
import type { EligibilityClass, AccountView, Address, Attestation, CancelAllRequest, CancelRequest, CloseAllRequest, EligibilityRequest, EligibilityView, HistoryPage, HouseView, OcoRequest, OrderRequest, PayoutsPage, PositionLevelsRequest, SessionKeyRequest, SessionKeyRevocationRequest, StreamMessage, WithdrawalPage, WithdrawalRequest, MarketView } from "../engine/types";
import type { MarkPage, MarkResolution } from "../engine/mark-types";
import type { OrderPreviewRequest, OrderPreviewWire } from "../engine/portfolio-types";
import type { HouseState } from "../engine/house-state";
import type { StatusNotice } from "../engine/notice-types";
import type { StatsReads } from "../engine/stats-types";
import type { CheckpointEntry } from "../engine/wire";
import type { HouseParams, QueueTotals } from "../house";
import { fixedToWire } from "../fixed";
import { MockVaultExit } from "./exit";
import { accountViewOf } from "./account-view";
import { mockHex } from "./hex";
import { cancelAll, closeAll } from "./batch";
import { placeOco } from "./oco";
import { placeMulti, previewMulti, type MultiOrderRequest, type MultiPreviewRequest, type MultiPreviewWire } from "./multi";
import { setPositionLevels } from "./level-request";
import { previewOrder } from "./preview";
import { knockOutSpec } from "./knock-out";
import { previewKnockOut } from "./knock-out-preview";
import { attestEligibility, cancelOrder, checkAccess, placeOrder } from "./orders";
import { mockTotals, queuePage, withdraw } from "./funds";
import { mockNotes } from "./notes";
import { binariesViewOf } from "./binary-quotes";
import type { BinariesView } from "../engine/binary-types";
import { mockSubAccounts } from "./sub-accounts";
import type { SubAccountRoutes } from "../engine/sub-account-types";
import { postedStanding } from "./monkey-state";
import { registerSessionKey, revokeSessionKey } from "./session-keys";
import { advance } from "./step";
import { emissionScheduleOf, houseFigures, marksPage, mockStats } from "./stats";
import { CHECKPOINT_EVERY, MOCK_PROTOCOL, type MockState } from "./state";

export { mockHex };

const MOCK_QUOTE_PREFIX = "MOCK-ATTESTATION-NOT-A-TEE:";
const toHex = (text: string) => Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");

/**
 * The latest checkpoint a log ending at `headSeq` would hold: one checkpoint per `CHECKPOINT_EVERY`
 * sequenced commands, the mock's compressed stand-in for the node's `checkpoint_every` cadence.
 */
export function mockCheckpoint(headSeq: number): CheckpointEntry | null {
  const seq = headSeq - (headSeq % CHECKPOINT_EVERY);
  if (seq === 0) return null;
  return { type: "checkpoint", offset: `${seq}:1`, seq, root: `0x${mockHex(`checkpoint:${seq}`, 32)}` };
}

/** How the node's attestation presents: the node's own mock quote, or a hardware quote nothing here can verify. */
export type AttestationMode = "mock" | "unverifiable";

export class MockEngineClient implements EngineClient {
  readonly signatures: SignatureChecks = "none";
  /** A stand-in deployment: the mock checks no signature, so nothing binds to it. */
  readonly deployment = { chainId: 31337, vault: `0x${mockHex("vault", 20)}` };
  /** The mock keeps its whole log in memory, so its head seq is always known. */
  get headSeq(): number | null {
    return this.state.log[this.state.log.length - 1]?.seq ?? null;
  }
  attestationMode: AttestationMode = "mock";
  /** The operator's status notice in force; none until the demo controls set one. Changed only by `setNotice`, which tells the watchers. */
  private notice: StatusNotice | null = null;
  private readonly watchers = new Set<(event: ClientEvent) => void>();

  /** The dashboard routes: the mock answers every one, as the node does. */
  readonly stats: StatsReads;
  readonly notes: NotesRoutes;
  readonly subAccounts: SubAccountRoutes;
  readonly vaultExit: MockVaultExit; // the simulated vault's exit, and the route's answers

  constructor(readonly state: MockState) {
    this.stats = mockStats(state);
    this.notes = mockNotes(state); this.subAccounts = mockSubAccounts(state);
    this.vaultExit = new MockVaultExit(state);
  }

  /** Advances the node's clock to `ms`. */
  tick(ms: number): void {
    advance(this.state, ms);
  }

  /** The newest messages of the log, oldest first: what a client that has just connected backfills. */
  recentLog(count: number): StreamMessage[] {
    return this.state.log.slice(-count);
  }

  async attestation(): Promise<Attestation> {
    const bundle = mockHex("bundle", 84);
    const reportData = mockHex("report", 64);
    const mock = this.attestationMode === "mock";
    return {
      provider: mock ? "mock" : "sev_snp",
      enclave_address: `0x${mockHex("enclave", 20)}`,
      config_sha256: mockHex("config", 32),
      tls_public_key_sha256: mockHex("tls", 32),
      bundle,
      report_data: reportData,
      quote: mock ? toHex(MOCK_QUOTE_PREFIX) + reportData : mockHex("quote", 96),
    };
  }

  /** The mock accepts its own quote and cannot verify a hardware one. */
  async verify(): Promise<AttestationStatus> {
    const attestation = await this.attestation();
    return checkAttestation(attestation, true) ?? {
      kind: "unverified",
      reason: "The demo cannot verify a server running on secure hardware, because it does not check hardware certificates or software releases.",
    };
  }

  /** The mock vouches for itself, and has no vault to read and no signer to judge. */
  async readChainThrough(): Promise<void> {}
  async heedVault(): Promise<void> {}
  signerNamed(): null { return null; }
  heedSigner(): void {}
  holdSigner(): void {}

  /** The mock's trust and feed never change; the only thing it reports is the operator's notice, which its controls set and clear. */
  watch(listener: (event: ClientEvent) => void): Unsubscribe {
    this.watchers.add(listener);
    if (this.notice !== null) listener({ type: "notice", notice: this.notice });
    return () => {
      this.watchers.delete(listener);
    };
  }

  /** Sets the operator's notice, or clears it with null, and tells every watcher. */
  setNotice(text: string | null): void {
    this.notice = text === null ? null : { text, set_at_ms: this.state.now };
    for (const watcher of this.watchers) watcher({ type: "notice", notice: this.notice });
  }

  async markets(): Promise<MarketView[]> {
    return this.marketViews();
  }

  /** The `GET /v1/markets` rows now, without waiting: the first server render reads these. */
  marketViews(): MarketView[] {
    return [...this.state.markets.values()].map(({ listed, open, halted, reduceOnly, mid, stress }) => ({
      ...listed.spec,
      open: open && !halted,
      reduce_only: reduceOnly || this.state.governance.reduceOnlyAt(listed.spec.id, this.state.now),
      mark: fixedToWire(mid),
      stress_level: stress,
    }));
  }

  async house(): Promise<HouseView> { return this.houseView(); }

  /** From V107, the bets listed on BTC-USD and ETH-USD, with their prices and what each side still takes. */
  async binaries(): Promise<BinariesView> { return binariesViewOf(this.state); }

  houseView(): HouseView {
    return houseFigures(this.state);
  }

  /** The parameters in force, as the mock's launch genesis set them, the checkpoint its log would hold, and the votes it mirrors; the mock relists nothing, so no listing notice waits. */
  async houseState(): Promise<HouseState> {
    return { seq: this.headSeq, params: this.state.params, checkpoint: mockCheckpoint(this.headSeq ?? 0), listingNotices: {}, governance: this.state.governance.houseGovernance(this.state.now) };
  }

  async protocolVersion(): Promise<number> { return MOCK_PROTOCOL; }

  /**
   * The house panel's state now, without waiting; what the mock branch of the session passes as the
   * store's initial state, so the page's first paint carries it.
   */
  housePanelSnapshot(): { params: HouseParams; checkpoint: CheckpointEntry | null; totals: QueueTotals; protocolVersion: number } {
    return {
      params: this.state.params, protocolVersion: MOCK_PROTOCOL,
      checkpoint: mockCheckpoint(this.headSeq ?? 0),
      totals: mockTotals(this.state),
    };
  }

  /** The public queue's size, summed from its entries. */
  async withdrawalTotals(): Promise<QueueTotals> {
    return mockTotals(this.state);
  }

  async account(address: Address): Promise<AccountView> {
    const view = this.accountView(address);
    if (!view) throw new EngineError(404, "not found");
    return view;
  }

  /** `GET /v1/accounts/{address}` now, without waiting; null for an account the node has never credited. */
  accountView(address: Address): AccountView | null {
    return accountViewOf(this.state, address);
  }

  /** Mock only: what a live node would tell the console about the caller's region. It is not a node route. */
  async accessProbe(): Promise<void> {
    checkAccess(this.state);
  }

  async nonce(address: Address): Promise<{ next_nonce: number }> {
    const key = address.toLowerCase();
    const held = this.state.sessionKeyNonces.get(key);
    if (held !== undefined) return { next_nonce: held };
    return { next_nonce: this.state.accounts.get(key)?.nextNonce ?? 0 };
  }

  async eligibility(address: Address): Promise<EligibilityView> {
    const given = this.state.accounts.get(address.toLowerCase())?.eligibility ?? null;
    const statement = given === "professional" ? "I attest that I am a professional client." : "I attest that I am an eligible client.";
    return { class: given, statement: given ? statement : null };
  }

  /** The account's cumulative MONKEY entitlement with its proof, against the mock vault's latest posted checkpoint; null when no allocation has reached it, as the node's 404. */
  async emissions(address: Address): Promise<EntitlementProof | null> {
    const entitled = this.state.entitledMonkey.get(address.toLowerCase());
    if (entitled === undefined) return null;
    return { seq: this.state.postedSeq, root: `0x${mockHex("emission-root", 64)}`, account: address, entitled: entitled.toString(), siblings: [], ...postedStanding(this.state.postedSeq, entitled) };
  }

  async exitProof(address: Address): Promise<unknown> { return this.vaultExit.proof(address); }

  async attestEligibility(request: EligibilityRequest): Promise<ActionResult> { return attestEligibility(this.state, request); }
  async placeOrder(request: OrderRequest): Promise<ActionResult> { return placeOrder(this.state, request); }
  async placeOco(request: OcoRequest): Promise<ActionResult> { return placeOco(this.state, request); }
  async placeMulti(request: MultiOrderRequest): Promise<ActionResult> { return placeMulti(this.state, request); }
  previewMulti(request: MultiPreviewRequest): Promise<MultiPreviewWire> { return previewMulti(this.state, request); }
  async cancelOrder(request: CancelRequest): Promise<ActionResult> { return cancelOrder(this.state, request); }
  async cancelAll(request: CancelAllRequest): Promise<ActionResult> { return cancelAll(this.state, request); }
  async closeAll(request: CloseAllRequest): Promise<ActionResult> { return closeAll(this.state, request); }
  async setPositionLevels(request: PositionLevelsRequest): Promise<ActionResult> { return setPositionLevels(this.state, request); }
  async preview(request: OrderPreviewRequest): Promise<OrderPreviewWire> { return knockOutSpec(this.state, request.market) === undefined ? previewOrder(this.state, request) : previewKnockOut(this.state, request); }

  async withdraw(request: WithdrawalRequest): Promise<ActionResult> { return withdraw(this.state, request); }
  async registerSessionKey(request: SessionKeyRequest): Promise<ActionResult> { return registerSessionKey(this.state, request); }
  async revokeSessionKey(request: SessionKeyRevocationRequest): Promise<ActionResult> { return revokeSessionKey(this.state, request); }

  /** The mock pays approved withdrawals itself, so it signs no authorization to reissue. */
  async reissue(): Promise<never> {
    throw new EngineError(404, "not found");
  }

  /** The mock pays every approval at once, so it holds no unpaid one: a loaded, empty list at its head. */
  async payouts(): Promise<PayoutsPage> {
    return { seq: this.headSeq, loaded: true, payouts: [], next: null };
  }

  /** The mock seeds its own chart history; there is no log scan to run. */
  async scanMarks() {
    return [];
  }

  /**
   * The mock's price charts seed from its own history, and the store asks only a signature-checking
   * client for marks; the House page's close-out map reads candles ending at the mock's index here.
   */
  async marks(market: number, resolution: MarkResolution, fromMs: number, toMs: number): Promise<MarkPage> {
    return marksPage(this.state, market, resolution, fromMs, toMs);
  }

  /** The mock streams no executable quotes; the ticket shows its own estimate. */
  quotes(): void {}

  async withdrawalQueue(address: Address): Promise<WithdrawalPage> {
    return queuePage(this.state, address);
  }

  /** The account's recorded eligibility class now, without waiting. */
  eligibilityClass(address: Address): EligibilityClass | null {
    return this.state.accounts.get(address.toLowerCase())?.eligibility ?? null;
  }

  async history(address: Address, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage> { return this.historyPage(address, params); }

  /** The emission schedule `GET /v1/monkey` serves: the mock's periods run from the epoch, and its open period is the one it accrues into. */
  async emissionSchedule(): Promise<EmissionSchedule> {
    return emissionScheduleOf(this.state);
  }

  /** `GET /v1/accounts/{address}/history` now, without waiting. */
  historyPage(address: Address, params: { limit?: number; before?: string; kind?: string }): HistoryPage {
    const items = (this.state.history.get(address.toLowerCase()) ?? []).filter((item) => params.kind === undefined || item.event.type === params.kind);
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const [beforeSeq = Number.POSITIVE_INFINITY, beforeIndex = 0] = params.before ? params.before.split(":").map(Number) : [];
    // Strictly older than the cursor, which names one event, not the whole command.
    const older = items.filter((item) => item.seq < beforeSeq || (item.seq === beforeSeq && item.index < beforeIndex)).reverse();
    const page = older.slice(0, limit);
    const last = page[page.length - 1];
    return { events: page.map((item) => ({ ...item.event, cursor: item.cursor, ts: item.ts })), next: older.length > limit && last ? last.cursor : null, retained_from_ms: this.state.historyFromMs };
  }

  subscribe(onMessage: (message: StreamMessage) => void): Unsubscribe {
    this.state.listeners.add(onMessage);
    return () => {
      this.state.listeners.delete(onMessage);
    };
  }
}
