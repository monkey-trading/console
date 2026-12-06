/** Tests only: a live client with canned reads, and a store over it. */

import type { AccessDepositWire, HeldDepositWire } from "../engine/access-types";
import type { AwardsView } from "../engine/award-types";
import { EngineError, type ActionResult, type ClientEvent, type EngineClient, type NotesRoutes, type SignatureChecks } from "../engine/client";
import type { EmissionSchedule } from "../engine/emission-schedule";
import type { EntitlementProof } from "../engine/emissions";
import type { NotesView } from "../engine/notes-types";
import type { BinariesView } from "../engine/binary-types";
import type { ScanBudget, ScannedMark } from "../engine/live-marks";
import type { SessionRule } from "../engine/mark-session";
import type { DistributionEpochsPage, OperatorList } from "../engine/staking-reads";
import type { ActivityPage, MonkeyView, OperatorRoute, PositionsView, SeriesPage, SeriesQuery, StatsReads } from "../engine/stats-types";
import type { AccountView, EligibilityClass, HistoryPage, ListingNotices, MarketId, PriceRules, StreamMessage, MarketView } from "../engine/types";
import type { MarkPage } from "../engine/mark-types";
import type { CheckpointEntry } from "../engine/wire";
import type { HouseParams, QueueTotals } from "../house";
import { WatchConnector } from "../engine/watch-wallet";
import type { StoreDeps } from "./store-deps";
import { ConsoleStore } from "./store";
import type { SubAccountRoutes } from "../engine/sub-account-types";

export const BTC: MarketView = {
  id: 1, symbol: "BTC-USD", open: true, reduce_only: false, mark: "100000", fx_mark: null, stress_level: 0,
  price_rules: { max_age_ms: 1_000, max_divergence_bps: 25, min_sources: 2 },
  schedule: { kind: "always_open" },
} as unknown as MarketView;
export const ACCOUNT = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

/** A client with canned reads and a handle to push its events and stream messages. */
export class FakeClient implements EngineClient {
  signatures: SignatureChecks = "checked";
  deployment = { chainId: 31337, vault: "0x5fbdb2315678afecb367f032d93f642f64180aa3" };
  /** The log head signed reads answer at, or null before any; a test may set it. */
  headSeq: number | null = null;
  /** The index marks `scanMarks` answers with; a test may set it. */
  scanned: ScannedMark[] = [];
  scans: { fromSeq: number; budget: ScanBudget; rules: Readonly<Record<number, PriceRules>>; sessions: Readonly<Record<number, SessionRule>> }[] = [];
  listener: ((event: ClientEvent) => void) | null = null;
  onMessage: ((message: StreamMessage) => void) | null = null;
  marketReads = 0;
  accountError: Error | null = null;
  /** Pages each marks read draws from, in order; the last one repeats. */
  marksPages: MarkPage[] = [{ entries: [], next: null }];
  marksReads: { market: number; resolution: string; fromMs: number; toMs: number }[] = [];
  status: Awaited<ReturnType<EngineClient["verify"]>> = { kind: "mock" };
  async attestation(): Promise<never> { throw new Error("unused"); }
  async verify() { return this.status; }
  watch(listener: (event: ClientEvent) => void) { this.listener = listener; return () => { this.listener = null; }; }
  /** When set, the markets read rejects with it, as a failing node answers. */
  marketError: Error | null = null;
  async markets() {
    this.marketReads++;
    if (this.marketError !== null) throw this.marketError;
    return this.marketList;
  }
  marketList: MarketView[] = [BTC];
  async house() { return { cash: "5", nav: "5", gross_exposure: "0" }; }
  /** The dashboard reads a test canned: each answers its field, or rejects with `statsError`. */
  statsError: Error | null = null;
  positionsView: PositionsView | null = null;
  seriesPage: SeriesPage | null = null;
  monkeyView: MonkeyView | null = null;
  activityPage: ActivityPage | null = null;
  statsReads: string[] = [];
  /** Every series query read, whole, for a test that asks which market and resolution it named. */
  seriesQueries: SeriesQuery[] = [];
  /** The notes read a test canned; null answers the node's 404 of a server that predates them. */
  notesView: NotesView | null = null;
  readonly notes: NotesRoutes = {
    view: async () => { if (this.notesView === null) throw new EngineError(404, "not found"); return this.notesView; },
    subscribe: () => { throw new EngineError(501, "no"); },
    redeem: () => { throw new EngineError(501, "no"); },
  };
  readonly subAccounts: SubAccountRoutes = { open: () => { throw new EngineError(501, "no"); }, transfer: () => { throw new EngineError(501, "no"); } };
  /** The binaries read a test canned, and how many times it was read; null answers the node's 404 of a server that predates them. */
  binariesView: BinariesView | null = null; binariesReads = 0;
  async binaries(): Promise<BinariesView> { this.binariesReads++; if (this.binariesView === null) throw new EngineError(404, "not found"); return this.binariesView; }
  readonly stats: StatsReads = {
    positions: async (market: MarketId) => this.canned(`positions:${market}`, this.positionsView),
    series: async (query: SeriesQuery) => {
      this.seriesQueries.push(query);
      return this.canned(`series:${query.metric}:${query.fromMs}:${query.limit}`, this.seriesPage);
    },
    pendingDeposit: async (chainRef) => this.pendingDeposits[chainRef] ?? null,
    heldDeposit: async (chainRef) => this.heldDeposits[chainRef] ?? null,
    monkey: async () => this.canned("monkey", this.monkeyView),
    activity: async () => this.canned("activity", this.activityPage),
    distributions: async () => { this.distributionReads++; if (this.distributionError !== null) throw this.distributionError; return this.distributionAnswer; },
    operator: async () => this.canned("operator", this.operatorRoute),
    operators: async () => this.canned("operators", this.operatorList),
    distributionEpochs: async (params) => this.canned(`epochs:${params.before ?? ""}`, this.epochsPages[String(params.before ?? "")] ?? null),
    awards: async () => this.canned("awards", this.awardsView),
    financing: async () => null,
  };
  /** What the awards read answers; null answers 404, as a node that predates the awards does. */
  awardsView: AwardsView | null = null;
  /** The deposits the access routes answer, by reference; any other answers 404. */
  pendingDeposits: Record<string, AccessDepositWire> = {};
  heldDeposits: Record<string, HeldDepositWire> = {};
  operatorList: OperatorList | null = null;
  /** Pages of closed epochs by `before`, "" for the newest. */
  epochsPages: Record<string, DistributionEpochsPage> = {};
  operatorRoute: OperatorRoute | null = null;
  /** What the distribution read answers, and how many times it was read. */
  distributionAnswer: Awaited<ReturnType<StatsReads["distributions"]>> = null;
  distributionError: Error | null = null;
  distributionReads = 0;
  private canned<T>(read: string, answer: T | null): T {
    this.statsReads.push(read);
    if (this.statsError !== null) throw this.statsError;
    if (answer === null) throw new EngineError(404, "not found");
    return answer;
  }
  /** Canned house-state reads, patched by a test; nulls answer "not read yet". */
  params: HouseParams | null = null;
  checkpoint: CheckpointEntry | null = null;
  listingNotices: ListingNotices = {};
  totals: QueueTotals = { count: 0, remaining: 0n, largest: null, head: null, seq: null, complete: true, stable: true };
  /** When set, the queue totals read rejects with it, as a failing node answers. */
  totalsError: Error | null = null;
  /** The log head the house state read answers at. */
  houseSeq: number | null = null;
  /** How many times the house state was read. */
  houseStateReads = 0;
  /** The protocol version the node states, and how many times it was read. */
  stated: number | null = 79; protocolVersionReads = 0;
  async protocolVersion() { this.protocolVersionReads++; return this.stated; }
  /** When set, the house state read rejects with it; `unavailable` answers as a node that predates the route does. */
  houseStateError: Error | null = null;
  unavailable = false;
  async houseState() {
    this.houseStateReads++;
    if (this.houseStateError !== null) throw this.houseStateError;
    return this.unavailable ? null : { seq: this.houseSeq, params: this.params, checkpoint: this.checkpoint, listingNotices: this.listingNotices, governance: null };
  }
  async withdrawalTotals() { if (this.totalsError !== null) throw this.totalsError; return this.totals; }
  /** Whether the account read answers as a credited account; false answers the node's 404. How many times the account and its entitlement were read. */
  credited = false;
  /** The bets a credited account's read holds; none while undefined. */
  heldBinaries: AccountView["binaries"] = undefined;
  accountReads = 0;
  emissionsReads = 0;
  async account(): Promise<AccountView> {
    this.accountReads++;
    if (this.accountError !== null) throw this.accountError;
    if (!this.credited) throw new EngineError(404, "not found");
    return { balance: "1000", equity: "1000", margin: "0", positions: {}, orders: {}, toxicity_bps: 0, ...(this.heldBinaries === undefined ? {} : { binaries: this.heldBinaries }) };
  }
  async accessProbe() {}
  /** The wallets each connection handed over, oldest first. */
  chainsRead: unknown[] = [];
  async readChainThrough(chain: unknown) { this.chainsRead.push(chain); }
  async heedVault() {}
  signerNamed() { return null; }
  heedSigner() {}
  holdSigner() {}
  async nonce() { return { next_nonce: 0 }; }
  /** The declaration the eligibility read answers with, and how many times it and the withdrawal queue were read. */
  declared: EligibilityClass | null = null;
  eligibilityReads = 0;
  queueReads = 0;
  async eligibility() { this.eligibilityReads++; return { class: this.declared, statement: null }; }
  /** The account's entitlement proof; a test may set it. */
  entitlement: EntitlementProof | null = null;
  async emissions() { this.emissionsReads++; return this.entitlement; }
  /** What the exit route answers; a test may set it, or set `exitError` to fail the read. */
  exitAnswer: unknown = null;
  exitError: Error | null = null;
  exitReads = 0;
  async exitProof() { this.exitReads++; if (this.exitError !== null) throw this.exitError; return this.exitAnswer; }
  async attestEligibility(): Promise<never> { throw new EngineError(501, "no"); }
  async placeOrder(): Promise<never> { throw new EngineError(501, "no"); }
  async cancelOrder(): Promise<never> { throw new EngineError(501, "no"); }
  async placeOco(): Promise<never> { throw new EngineError(501, "no"); }
  async placeMulti(): Promise<never> { throw new EngineError(501, "no"); }
  async previewMulti(): Promise<never> { throw new EngineError(404, "not found"); }
  async cancelAll(): Promise<never> { throw new EngineError(501, "no"); }
  async closeAll(): Promise<never> { throw new EngineError(501, "no"); }
  async setPositionLevels(): Promise<never> { throw new EngineError(501, "no"); }
  async preview(): Promise<never> { throw new EngineError(404, "not found"); }
  async withdraw(): Promise<never> { throw new EngineError(501, "no"); }
  /** Canned session-key registration and revocation answers; a test may replace them. */
  sessionKeyResult: ActionResult = { seq: 1, events: [{ type: "session_key_registered", account: "0x0", session_key: "0x0", expires_at: 0 }] };
  async registerSessionKey(): Promise<ActionResult> { return this.sessionKeyResult; }
  async revokeSessionKey(): Promise<ActionResult> { return { seq: 1, events: [{ type: "session_key_revoked", account: "0x0", session_key: "0x0" }] }; }
  async reissue(): Promise<never> { throw new EngineError(501, "no"); }
  async payouts() { return { seq: null, loaded: true, payouts: [], next: null }; }
  async scanMarks(fromSeq: number, budget: ScanBudget, rules: Readonly<Record<number, PriceRules>>, sessions: Readonly<Record<number, SessionRule>>) { this.scans.push({ fromSeq, budget, rules, sessions }); return this.scanned; }
  async marks(market: number, resolution: "1s" | "1m" | "1h" | "1d", fromMs: number, toMs: number) {
    this.marksReads.push({ market, resolution, fromMs, toMs });
    const page = this.marksPages[Math.min(this.marksReads.length - 1, this.marksPages.length - 1)];
    if (page === undefined) throw new Error("no marks page canned");
    return page;
  }
  quotes() {}
  async withdrawalQueue() { this.queueReads++; return { seq: 1, queue: [], next: null }; }
  /** Canned history, replaced by a test: what each `history` read answers, and the reads made. */
  historyAnswer: (params: { kind?: string; before?: string; limit?: number }) => HistoryPage = () => ({ events: [], next: null, retained_from_ms: null });
  historyReads: { address: string; kind?: string; before?: string; limit?: number }[] = [];
  async history(address: string, params: { kind?: string; before?: string; limit?: number } = {}) { this.historyReads.push({ address, ...params }); return this.historyAnswer(params); }
  /** What `emissionSchedule` answers: a schedule, null for a node without the route, or an error. */
  schedule: EmissionSchedule | null | Error = null;
  scheduleReads = 0;
  async emissionSchedule() { this.scheduleReads++; if (this.schedule instanceof Error) throw this.schedule; return this.schedule; }
  private readonly subscribers = new Set<(message: StreamMessage) => void>();
  /** Each subscriber, the store's and its confirmed path's, takes every message a test delivers through `onMessage`. */
  subscribe(onMessage: (message: StreamMessage) => void) {
    this.subscribers.add(onMessage);
    this.onMessage = (message) => { for (const subscriber of [...this.subscribers]) subscriber(message); };
    return () => { this.subscribers.delete(onMessage); if (this.subscribers.size === 0) this.onMessage = null; };
  }
}

export function setup(extra: Partial<StoreDeps> = {}) {
  const client = new FakeClient();
  const store = new ConsoleStore({
    client, wallets: new WatchConnector(() => `?account=${ACCOUNT}`), history: () => [],
    initial: { markets: [], house: { cash: "0", nav: "0", gross_exposure: "0" }, startMs: 0 },
    ...extra,
  });
  return { client, store };
}
