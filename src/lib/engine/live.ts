/** The engine client for a real node: verified attestation, signed reads, and the signed stream. */

import type { AttestationStatus, FeedStatus } from "./attestation";
import type { BinariesView } from "./binary-types";
import type { DeploymentReads, VaultFacts } from "./registry";
import { EngineError, type ActionResult, type ClientEvent, type EngineClient, type SignatureChecks, type Unsubscribe } from "./client";
import type { EntitlementProof } from "./emissions";
import { setParamsOf, type QueueTotals } from "../house";
import type { MultiOrderRequest, MultiPreviewRequest, MultiPreviewWire } from "./multi-types";
import { HouseFold, readHouseState, readProtocolVersion, type HouseState } from "./house-state";
import { QueueTotalsWalk } from "./live-queue";
import { historyPageOf, historyPath, readEmissionSchedule } from "./live-ledger";
import type { EmissionSchedule } from "./emission-schedule";
import { liveNotes } from "./live-notes";
import { liveSubAccounts } from "./live-sub-accounts";
import { liveStats, readClaim } from "./live-stats";
import type { OperatorRoute } from "./stats-types";
import { collateral, plainText, READ_TIMEOUT_MS } from "./live-plain";
import { scanForMarks, type ScanBudget, type ScannedMark } from "./live-marks";
import type { SessionRule } from "./mark-session";
import { StatusWatch } from "./live-status";
import type { LiveDeps } from "./live-deps";
import { HistoryEvidence } from "./history-evidence";
import { LiveStream, type QuoteRequest } from "./live-stream";
import { VaultReads, VerifierLoader } from "./live-verifier";
import { SignedTransport } from "./transport";
import { NodeTrust } from "./trust";
import type { AccountView, Address, Attestation, CancelAllRequest, CancelRequest, CloseAllRequest, EligibilityRequest, EligibilityView, HistoryPage, HouseView, OcoRequest, OrderRequest, PayoutsPage, PositionLevelsRequest, PriceRules, SessionKeyRequest, SessionKeyRevocationRequest, StreamMessage, WithdrawalPage, WithdrawalRequest, MarketId, MarketView } from "./types";
import type { MarkPage, MarkResolution } from "./mark-types";
import type { EnclaveIdentity } from "./verifier";
import { newChallenge } from "./wire";

export type { LiveDeps } from "./live-deps";

export class LiveEngineClient implements EngineClient {
  readonly signatures: SignatureChecks = "checked";
  /** The vault's facts through the connected wallet. */
  private readonly vault: VaultReads;
  private readonly verifiers: VerifierLoader;
  private readonly trust: NodeTrust;
  private readonly transport: SignedTransport;
  private readonly listeners = new Set<(event: ClientEvent) => void>();
  private readonly subscribers = new Set<(message: StreamMessage) => void>();
  private readonly confirmedSubscribers = new Set<(message: StreamMessage) => void>();
  private confirmedTs = 0; // the newest confirmed command's sequenced time
  private stream: LiveStream | null = null;
  private readonly status: StatusWatch; // the server's operating state, from the stream and from reads while it is down
  /** The quotes the page wants, kept for a stream opened later. */
  private quoteRequest: QuoteRequest | null = null;
  /** The log head seq of the last signed answer that named one; null before the first. */
  headSeq: number | null = null;
  readonly deployment: { chainId: number; vault: string };
  /** The newest house parameters and checkpoint seen, from reads of the route and the stream. */
  private readonly houseFold = new HouseFold();
  /** The public withdrawal queue's size, walked within a page cap and cached for its TTL. */
  private readonly totalsWalk: QueueTotalsWalk;
  readonly withdrawalTotals: () => Promise<QueueTotals>;
  private readonly lastRoute: { route: OperatorRoute | null } = { route: null }; // stays with a refusal
  readonly stats = liveStats((path) => this.transport.get(path), (route) => this.trust.heedOperator(route), this.lastRoute, (signer) => this.trust.heedSigner(signer));
  readonly notes = liveNotes((path) => this.transport.get(path), (path, body) => this.action("POST", path, body));
  readonly subAccounts = liveSubAccounts((path, body) => this.action("POST", path, body));
  readonly signerNamed: EngineClient["signerNamed"] = () => this.trust.signerNamed;
  readonly heedSigner: EngineClient["heedSigner"] = (signer) => this.trust.heedSigner(signer);
  readonly holdSigner: EngineClient["holdSigner"] = (signer) => this.trust.holdSigner(signer);
  readonly emissions: (address: Address) => Promise<EntitlementProof | null>;

  /** The history each verified version 2 answer and frame named, held for a later export as evidence; nothing in it is shown to a trader. */
  readonly evidence: HistoryEvidence;
  private readonly answerVersion: 1 | 2;

  constructor(private readonly deps: LiveDeps) {
    this.answerVersion = deps.answerVersion ?? 1;
    this.evidence = deps.evidence ?? new HistoryEvidence();
    this.deployment = { chainId: deps.chainId, vault: deps.vault };
    const challenge = deps.challenge ?? (() => newChallenge());
    this.verifiers = new VerifierLoader(deps.loadVerifier, deps.scheduler);
    this.vault = new VaultReads(deps.scheduler, deps.nowMs, () => this.trust.vaultAnsweredLate());
    this.trust = new NodeTrust({
      attestation: () => plainText(deps, "/v1/attestation"),
      collateral: () => collateral(deps),
      verifier: () => this.verifiers.load(), releases: deps.releases, devDigests: deps.devDigests ?? [], acceptsMock: deps.acceptsMock, nowMs: deps.nowMs,
      vaultFacts: () => this.vault.facts(),
      onStatus: (status) => {
        if (status.kind === "unverified") this.stream?.distrust(status.reason);
        this.emit({ type: "attestation", status });
      },
      onEnclaveChanged: () => this.emit({ type: "enclave" }),
      onSignerNamed: () => this.emit({ type: "signer" }),
      operatorClaim: (signer) => readClaim(() => this.transport.getUnder("/v1/operator?limit=1", signer), this.lastRoute),
    });
    this.transport = new SignedTransport({ ...deps, verifier: () => this.verifiers.loaded(), trust: this.trust, challenge, signal: this.signal, answerVersion: this.answerVersion, evidence: this.evidence });
    const trusted = () => ["mock", "verified", "attested"].includes(this.trust.status.kind);
    this.status = new StatusWatch({ read: () => this.transport.get("/v1/status"), scheduler: deps.scheduler, report: (server) => this.emit({ type: "server", server }), trusted });
    this.totalsWalk = new QueueTotalsWalk(this.transport, deps.nowMs);
    this.withdrawalTotals = () => this.totalsWalk.totals();
    this.emissions = (address) =>
      this.transport.get(`/v1/accounts/${address}/emissions`).then(
        (proof) => proof as EntitlementProof,
        (error: unknown) => {
          if (error instanceof EngineError && error.status === 404) return null;
          throw error;
        },
      );
  }

  private emit(event: ClientEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  watch(listener: (event: ClientEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async readChainThrough(chain: DeploymentReads | null): Promise<void> {
    if (this.vault.uses(chain)) return;
    this.vault.use(chain);
    if (chain !== null && this.trust.judgedByVault) await this.trust.verifyAfresh();
  }

  async heedVault(facts: VaultFacts, chain: DeploymentReads): Promise<void> {
    if (!this.vault.uses(chain)) return;
    this.vault.note(facts);
    await this.trust.heedVault(facts.signer);
  }

  private readonly signal = (): AbortSignal => this.deps.signal?.() ?? AbortSignal.timeout(READ_TIMEOUT_MS);

  async attestation(): Promise<Attestation> {
    // The quote binds these fields and the verifier checks them; a wrong shape fails there.
    return JSON.parse(await plainText(this.deps, "/v1/attestation")) as Attestation;
  }

  async verify(): Promise<AttestationStatus> {
    await this.trust.verify();
    return this.trust.status;
  }

  // The routes' bodies are signed by the attested enclave, so their shape is the engine's.
  async markets(): Promise<MarketView[]> {
    const answer = await this.transport.getSigned("/v1/markets");
    this.headSeq = answer.seq;
    return answer.body as MarketView[];
  }

  async house(): Promise<HouseView> {
    return (await this.transport.get("/v1/house")) as HouseView;
  }

  async binaries(): Promise<BinariesView> { return (await this.transport.get("/v1/binaries")) as BinariesView; }

  /** The house's latest parameters and checkpoint in one signed read; null from a node that predates the route. */
  houseState(): Promise<HouseState | null> {
    return readHouseState(() => this.transport.get("/v1/house/state"), this.houseFold);
  }

  protocolVersion(): Promise<number | null> { return readProtocolVersion(() => this.transport.get("/v1/benchmarks")); }

  async account(address: Address): Promise<AccountView> {
    return (await this.transport.get(`/v1/accounts/${address}`)) as AccountView;
  }

  /** The engine has no region route: it screens each action, so a refusal reaches a live client as the action's. */
  async accessProbe(): Promise<void> {}

  async nonce(address: Address): Promise<{ next_nonce: number; time_ms: number }> {
    const answer = await this.transport.getSigned(`/v1/accounts/${address}/nonce`);
    // The attested enclave signed this answer to the nonce route, so its shape is the engine's.
    return { next_nonce: (answer.body as { next_nonce: number }).next_nonce, time_ms: answer.timeMs };
  }

  exitProof(address: Address): Promise<unknown> {
    return this.transport.get(`/v1/accounts/${address}/exit`).catch((error: unknown) => { if (error instanceof EngineError && error.status === 404) return null; throw error; });
  }

  async eligibility(address: Address): Promise<EligibilityView> {
    return (await this.transport.get(`/v1/accounts/${address}/eligibility`)) as EligibilityView;
  }

  async withdrawalQueue(address: Address): Promise<WithdrawalPage> {
    return (await this.transport.get(`/v1/accounts/${address}/withdrawals`)) as WithdrawalPage;
  }

  async history(address: Address, params: { limit?: number; before?: string; kind?: string }): Promise<HistoryPage> {
    return historyPageOf(await this.transport.get(historyPath(address, params)));
  }

  emissionSchedule(): Promise<EmissionSchedule | null> { return readEmissionSchedule(() => this.stats.monkey()); }

  /** Sends a signed action — `POST`, or `DELETE` for the session-key revocation — and answers with the events its command produced, signed for this request. */
  private async action(method: "POST" | "DELETE", path: string, body: unknown): Promise<ActionResult> {
    const answer = method === "POST" ? await this.transport.post(path, body) : await this.transport.delete(path, body);
    if (!Array.isArray(answer.body)) throw new EngineError(0, "The server's response to your request could not be read.");
    // The attested enclave signed this list for this request, so its events are the engine's.
    return { seq: answer.seq ?? 0, events: answer.body as ActionResult["events"] };
  }

  attestEligibility(request: EligibilityRequest): Promise<ActionResult> { return this.action("POST", "/v1/eligibility", request); }

  placeOrder(request: OrderRequest): Promise<ActionResult> { return this.action("POST", "/v1/orders", request); }

  placeOco(request: OcoRequest): Promise<ActionResult> { return this.action("POST", "/v1/orders/oco", request); }
  placeMulti(request: MultiOrderRequest): Promise<ActionResult> { return this.action("POST", "/v1/orders/multi", request); }
  async previewMulti(r: MultiPreviewRequest): Promise<MultiPreviewWire> { return (await this.transport.get(`/v1/accounts/${r.account}/preview/multi?${new URLSearchParams({ legs: r.legs.map((l) => `${l.market}:${l.side}:${l.qty}`).join(","), reduce_only: String(r.reduceOnly) })}`)) as MultiPreviewWire; }
  cancelOrder(request: CancelRequest): Promise<ActionResult> { return this.action("POST", "/v1/orders/cancel", request); }

  cancelAll(request: CancelAllRequest): Promise<ActionResult> { return this.action("POST", "/v1/orders/cancel-all", request); }
  closeAll(request: CloseAllRequest): Promise<ActionResult> { return this.action("POST", "/v1/positions/close-all", request); }
  setPositionLevels(request: PositionLevelsRequest): Promise<ActionResult> { return this.action("POST", "/v1/positions/levels", request); }
  /** From V84, an exact market order's verdict: the request is unsigned, and the enclave signs the answer for it. */
  async preview(r: import("./portfolio-types").OrderPreviewRequest): Promise<import("./portfolio-types").OrderPreviewWire> { return (await this.transport.get(`/v1/accounts/${r.account}/preview?${new URLSearchParams({ market: String(r.market), side: r.side, qty: r.qty, reduce_only: String(r.reduceOnly), ...(r.level === undefined ? {} : { level: r.level }) })}`)) as import("./portfolio-types").OrderPreviewWire; }

  withdraw(request: WithdrawalRequest): Promise<ActionResult> { return this.action("POST", "/v1/withdrawals", request); }

  registerSessionKey(request: SessionKeyRequest): Promise<ActionResult> { return this.action("POST", "/v1/session-keys", request); }

  /** The node's route is `DELETE` with the same signed body shape as the registration, minus the expiry. */
  revokeSessionKey(request: SessionKeyRevocationRequest): Promise<ActionResult> { return this.action("DELETE", "/v1/session-keys", request); }

  async reissue(account: Address, nonce: number, body: { replaces_expires_at: number; signature: string }): Promise<void> {
    await this.transport.post(`/v1/accounts/${account}/withdrawals/${nonce}/reissue`, body);
  }

  async payouts(account: Address, page: { limit: number; after?: number }): Promise<PayoutsPage> {
    const query = new URLSearchParams({ limit: String(page.limit), ...(page.after === undefined ? {} : { after: String(page.after) }) });
    return (await this.transport.get(`/v1/accounts/${account}/payouts?${query}`)) as PayoutsPage;
  }

  async scanMarks(fromSeq: number, budget: ScanBudget, rules: Readonly<Record<number, PriceRules>>, sessions: Readonly<Record<number, SessionRule>>, dead?: () => boolean): Promise<ScannedMark[]> {
    const signer = await this.trust.signer();
    return scanForMarks(this.scanDeps(signer), fromSeq, budget, rules, sessions, () => dead?.() === true || this.trust.refuses(signer));
  }

  /** The deps a signed log scan takes: the stream origin, a verified signer, and a fresh challenge. */
  private scanDeps(signer: EnclaveIdentity): import("./log-scan").ScanDeps {
    return { ...this.deps, origin: this.deps.streamOrigin, signer, verifier: this.verifiers.loaded(), challenge: this.deps.challenge ?? (() => newChallenge()), answerVersion: this.answerVersion, evidence: this.evidence };
  }

  /** The market's index-mark history, one signed page; the enclave signs the shape, as every answer. */
  async marks(market: MarketId, resolution: MarkResolution, fromMs: number, toMs: number): Promise<MarkPage> {
    return (await this.transport.get(`/v1/markets/${market}/marks?${new URLSearchParams({ resolution, from_ms: String(fromMs), to_ms: String(toMs) })}`)) as MarkPage;
  }

  /** The offset of the newest log message the stream's chain points confirmed; null before one. */
  confirmedOffset(): string | null {
    return this.stream?.confirmedOffset() ?? null;
  }
  confirmedMs = (): number => this.confirmedTs;
  unconfirmed = (): { offsets: string[]; fromMs: number | null } => this.stream?.unconfirmed() ?? { offsets: [], fromMs: null };

  quotes(request: QuoteRequest | null): void {
    this.quoteRequest = request;
    this.stream?.setQuotes(request);
  }

  /** Each command once a chain point has confirmed it; the stream stays open while any subscribes. */
  subscribeConfirmed(onMessage: (message: StreamMessage) => void): Unsubscribe {
    this.confirmedSubscribers.add(onMessage);
    const stop = this.subscribe(() => undefined);
    return () => {
      this.confirmedSubscribers.delete(onMessage);
      stop();
    };
  }

  subscribe(onMessage: (message: StreamMessage) => void): Unsubscribe {
    this.subscribers.add(onMessage);
    if (this.stream === null) {
      const stream = new LiveStream({
        ...this.deps, answerVersion: this.answerVersion, evidence: this.evidence, verifier: () => this.verifiers.loaded(), origin: this.deps.streamOrigin, trust: this.trust, challenge: this.deps.challenge ?? (() => newChallenge()),
        onMessage: (message) => { for (const subscriber of this.subscribers) subscriber(message); },
        onConfirmedCommand: (message) => {
          this.confirmedTs = Math.max(this.confirmedTs, message.ts);
          const entry = setParamsOf(message.cmd, message.events);
          if (entry !== null) this.houseFold.foldStreamParams(message.seq, entry);
          for (const subscriber of this.confirmedSubscribers) subscriber(message);
        },
        onUnconfirmed: ({ offsets, fromMs }) => this.emit({ type: "unconfirmed", offsets, fromMs }),
        onQuote: (quote) => this.emit({ type: "quote", quote }),
        onQuoteError: (error) => this.emit({ type: "quote_error", error }),
        onWithdrawal: (withdrawal) => this.emit({ type: "withdrawal", withdrawal }),
        onCheckpoint: (checkpoint) => { this.houseFold.foldCheckpoint(checkpoint); this.emit({ type: "checkpoint", seq: checkpoint.seq }); },
        onProblem: (reason) => this.emit({ type: "problem", reason }),
        statusFrames: () => this.status.frames(), onStatus: (status) => this.status.frame(status),
        readNotice: () => this.transport.get("/v1/notice"), onNotice: (notice) => this.emit({ type: "notice", notice }),
        onFeed: (status: FeedStatus, time?: number) => {
          this.status.feed(status);
          this.emit(time === undefined ? { type: "feed", status } : { type: "feed", status, time });
        },
      });
      this.stream = stream;
      stream.setQuotes(this.quoteRequest);
      stream.start();
    }
    return () => {
      this.subscribers.delete(onMessage);
      if (this.subscribers.size === 0) {
        this.stream?.stop();
        this.status.stop();
        this.stream = null;
      }
    };
  }
}
