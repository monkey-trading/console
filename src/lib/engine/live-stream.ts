/** The signed WebSocket stream: verifies each frame in order with its chain points, tracks staleness, and reconnects after what was confirmed. */

import type { FeedStatus } from "./attestation";
import { coveredBy, frameEvidence, FrameSession, holdRefused, isBarePoint, liveEnd, resumeQuery, withdrawnSpan, type RefusedHold, type Resume } from "./live-frames";
import { NoticeWatch } from "./live-notice";
import type { QuoteRequest, Socket, StreamDeps } from "./live-stream-deps";
import type { SignerPair } from "./signer-pair";
import { CLOCK_TOLERANCE_MS } from "./transport";
import type { Address } from "./types";
import type { EnclaveIdentity } from "./verifier";
import { parseFrameMessage, parseSignedFrame } from "./wire";

export type { QuoteRequest, Scheduler, Socket, StreamDeps } from "./live-stream-deps";

/** What the trader is told when a frame or chain point fails to verify, a point is late, or the server contradicts what was shown; the verifier's own reason names internals a trader does not read. */
export const UNCONFIRMED = "The connection to the trading server could not be confirmed, so it has been reopened.";

/** The feed is stale after this many heartbeat intervals without a valid frame. */
export const STALE_AFTER_INTERVALS = 3;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;

/** One signed stream that stays open, at most one socket at a time. */
export class LiveStream {
  private socket: Socket | null = null;
  private stopped = true;
  private feed: FeedStatus = "connecting";
  private watchdog: unknown = null;
  private retry: unknown = null;
  private backoff = RECONNECT_MIN_MS;
  /** Whether the outage in progress has been reported, so it is reported once however many attempts it takes. */
  private reported = false;
  /** Bumped on each connection, so a late event from a closed socket is ignored. */
  private generation = 0;
  /**
   * Ends the open connection when the node's verdict ends.
   * The connection fails at once, unless the vault rejected its signer on a version 2 stream.
   * Then it reads for one heartbeat interval first.
   * It is null when no connection is open.
   */
  private windDown: ((reason: string) => void) | null = null;
  /** The quotes the page wants, sent on each connection once it opens. */
  private quotes: QuoteRequest | null = null;
  /**
   * The quote request sent on the open connection, as sent; whether the node refused it; and whether
   * the page asked for it again before the answer came, so a refusal that arrives later is retried once.
   */
  private sent: { account: Address; op: string; refused: boolean; again: boolean } | null = null;
  /** Whether the socket has opened, so it can carry the quote request. */
  private connected = false;
  /** The open connection's chain points and what it showed; null between connections. */
  private session: FrameSession | null = null;
  /** Where the next connection resumes, once one has ended; null at the start. */
  private resume: Resume | null = null;
  /** When the last frame was taken, on the device clock. */
  private lastFrameMs = 0;
  /** The signed time of the last frame verified, and of the last a chain point confirmed, which a feed going stale names. */
  private frameTime = 0;
  private confirmedTime: number | undefined;

  /** The operator's status notice, read before each connection asks for its frames, which a node that predates the route is not asked for. */
  private readonly notice = new NoticeWatch({ read: () => this.deps.readNotice(), report: (notice) => this.deps.onNotice(notice) });

  constructor(private readonly deps: StreamDeps) {}

  start(): void {
    this.stopped = false;
    void this.open();
  }

  /**
   * Asks for `request`'s quotes, or for none. Sent at once on an open connection, unless the node is
   * already serving the same request; a request it refused, such as for an account not yet credited,
   * is sent again, since the account may have been credited since.
   */
  setQuotes(request: QuoteRequest | null): void {
    this.quotes = request;
    if (this.connected) this.sendQuotes();
  }

  /** Sends the wanted quote request; no request after one was sent ends it with an empty market list. */
  private sendQuotes(): void {
    const request = this.quotes ?? (this.sent === null ? null : { account: this.sent.account, markets: [] });
    if (request === null) return;
    const op = JSON.stringify({ op: "quotes", account: request.account, markets: request.markets });
    if (this.sent?.op === op && !this.sent.refused) {
      this.sent.again = true;
      return;
    }
    this.sent = { account: request.account, op, refused: false, again: false };
    this.socket?.send(op);
  }

  /** The node's verdict ended: an open connection stops, marks the feed stale and comes back only through the next verdict, since its frames are checked against the signer it opened with. */
  distrust(reason: string): void {
    if (this.stopped || this.socket === null) return;
    if (this.windDown === null) this.fail(reason);
    else this.windDown(reason);
  }

  /** The offset of the newest log message a chain point confirmed, which a connection that ends is resumed after; null before one. */
  confirmedOffset(): string | null {
    return this.session?.confirmedOffset ?? this.resume?.after ?? null;
  }

  /** What was shown and no chain point has confirmed yet, on the open connection or the one the next resumes, for a move to another server to withdraw. */
  unconfirmed(): { offsets: string[]; fromMs: number | null } {
    return withdrawnSpan(this.session?.pending() ?? this.resume?.shown ?? [], this.confirmedOffset());
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.notice.stop();
    this.connected = false;
    this.endSession();
    this.resume = null; // a stream started again begins at the live end
    this.confirmedTime = undefined;
    this.clearTimers();
    this.socket?.close();
    this.socket = null;
  }

  private clearTimers(): void {
    if (this.watchdog !== null) this.deps.scheduler.clearTimeout(this.watchdog);
    if (this.retry !== null) this.deps.scheduler.clearTimeout(this.retry);
    this.watchdog = this.retry = null;
  }

  /** Ends the open connection's session, keeping where the next one resumes. */
  private endSession(): void {
    if (this.session !== null) this.resume = this.session.end(this.lastFrameMs);
    this.session = null;
  }

  private setFeed(status: FeedStatus, time?: number): void {
    if (status === this.feed) return;
    this.feed = status;
    this.deps.onFeed(status, time);
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    const generation = ++this.generation;
    let signer: EnclaveIdentity;
    try {
      signer = await this.deps.trust.signer();
    } catch (error) {
      if (generation === this.generation) this.fail(error instanceof Error ? error.message : "The server has not yet been verified.");
      return;
    }
    // Stopped while the node was being verified: nothing is asked of it, since a late answer would reach the page after a newer stream's.
    if (generation !== this.generation || this.stopped) return;
    const [status, notice] = await Promise.all([this.deps.statusFrames(), this.notice.frames()]);
    if (generation !== this.generation || this.stopped) return;
    const challenge = this.deps.challenge();
    // A connection resumes after the newest confirmed log message, to send again what was shown after it; the first, and one after a long
    // outage, starts at the live end, and the store reads what the outage missed.
    const { query, withdrawn } = resumeQuery(this.resume, this.deps.nowMs());
    if (withdrawn.length > 0) this.deps.onUnconfirmed(withdrawnSpan(withdrawn, this.confirmedOffset()));
    const path = `/v1/stream?signed=1${this.deps.answerVersion === 2 ? "&version=2" : ""}${status ? "&status=1" : ""}${notice ? "&notice=1" : ""}${query}&challenge=${challenge}`;
    const frames = this.deps.verifier().openFrames({ signer, chainId: this.deps.chainId, vault: this.deps.vault, challenge, pathAndQuery: path, heartbeatMs: this.deps.heartbeatMs, version: this.deps.answerVersion });
    /** The reason the connection is winding down after the vault rejected its signer, or null while it is not. */
    let ended: string | null = null;
    // A live-end connection keeps the newest confirmed offset as its floor, so no frame of it can reuse a confirmed line's offset.
    const session = new FrameSession(frames, query === "" ? liveEnd(this.resume) : this.resume, {
      scheduler: this.deps.scheduler, monotonicMs: () => this.deps.monotonicMs(), heartbeatMs: this.deps.heartbeatMs,
      // A connection that is winding down ends for that reason alone, and the rejected signer is not checked again.
      onDeadline: () => {
        if (generation !== this.generation) return;
        if (ended === null) this.fail(UNCONFIRMED, signer);
        else this.fail(ended);
      },
      onConfirmed: (confirmed) => {
        this.confirmedTime = this.frameTime;
        for (const shown of confirmed) this.confirmed(shown.msg);
      },
    });
    this.session = session;
    this.resume = null;
    let expected = 0;
    /** What the connection holds as evidence, and the last frame it verified, which a bare chain point then covers. */
    const hold: RefusedHold = { evidence: this.deps.evidence, path, signer: { address: signer.address, pqKeyId: signer.pqKeyId }, last: null };
    // The chain points that cover the signer's last frames may still be on their way, and their signatures stay valid evidence.
    // So a version 2 connection whose signer was rejected reads for one heartbeat interval before it closes.
    // It shows nothing in that time and holds what verifies, and it closes at once on any message except a heartbeat without a chain point.
    this.windDown = (reason) => {
      if (ended !== null) return;
      if (this.deps.answerVersion !== 2 || !this.deps.trust.refuses(signer)) return this.fail(reason);
      ended = reason;
      this.connected = false;
      if (this.watchdog !== null) this.deps.scheduler.clearTimeout(this.watchdog);
      this.watchdog = null;
      this.setFeed("stale", this.confirmedTime ?? this.deps.nowMs());
      this.deps.scheduler.setTimeout(() => { if (generation === this.generation) this.fail(reason); }, this.deps.heartbeatMs);
    };
    const socket = this.deps.openSocket(this.deps.origin + path);
    this.socket = socket;
    this.connected = false;
    this.sent = null;
    this.armWatchdog(generation);
    socket.onopen = () => {
      if (generation !== this.generation) return;
      this.connected = true;
      this.sendQuotes();
    };
    socket.onmessage = (event) => {
      if (generation !== this.generation) return;
      const text = typeof event.data === "string" ? event.data : null;
      // The vault named another signer since this connection opened.
      // The signatures of its frames and points stay valid, but nothing they would confirm is passed on until a connection to the signer named is verified.
      if (ended !== null || this.deps.trust.refuses(signer)) {
        this.windDown?.(this.deps.trust.whyRefused(signer));
        if (ended === null) return undefined; // the wind-down failed the connection at once
        const reading = text !== null && holdRefused(frames, text, this.deps.monotonicMs(), hold);
        return reading ? undefined : this.fail(ended);
      }
      if (text !== null && isBarePoint(text)) {
        if (!session.confirmPoint(text).ok) return this.fail(UNCONFIRMED, signer);
        const covered = coveredBy(hold.last, text);
        if (covered !== null) this.deps.evidence.record(covered);
        return undefined;
      }
      const frame = text === null ? null : parseSignedFrame(text);
      if (text === null || frame === null) return this.fail("The server sent an update that was not signed.");
      if (frame.n !== expected) return this.fail("An update from the server was missed, repeated or received out of order.");
      this.frameTime = frame.time;
      const checked = session.verify(text);
      if (!checked.ok) return this.fail(UNCONFIRMED, signer);
      const named = frames.history();
      if (named !== null) {
        hold.last = frameEvidence(frame, named, path, hold.signer);
        this.deps.evidence.record(hold.last);
      }
      const skewMs = frame.time - this.deps.nowMs();
      if (Math.abs(skewMs) > CLOCK_TOLERANCE_MS) {
        this.deps.trust.clockWrong(skewMs);
        return this.fail("Your device clock is incorrect, so live updates have stopped.");
      }
      const message = parseFrameMessage(checked.msg);
      if (message === null) return this.fail("The server sent an update that this version of the app does not recognise.");
      // A command's sequenced time is at most its frame's, which is held to the device clock, so a frame no point confirms cannot move the clock past it.
      const shownTs = message.type === "command" ? Math.min(message.ts, frame.time) : null;
      if (message.type === "heartbeat" && session.beyondHead(message.head)) return this.contradicted(session, signer);
      const resent = session.take("offset" in message ? { offset: message.offset, msg: checked.msg, ts: shownTs } : null);
      if (resent === "differs") return this.contradicted(session, signer);
      this.lastFrameMs = this.deps.nowMs();
      expected++;
      this.backoff = RECONNECT_MIN_MS;
      this.reported = false;
      this.deps.trust.clockRight();
      this.setFeed("live", frame.time);
      this.armWatchdog(generation);
      // Shown before the connection was interrupted, and sent again unchanged.
      if (resent === "again") return;
      if (message.type === "close") return this.fail("The connection to the server was closed.");
      if (message.type === "command") this.deps.onMessage(shownTs === null || shownTs === message.ts ? message : { ...message, ts: shownTs });
      else if (message.type === "quote") this.deps.onQuote(message);
      else if (message.type === "status") this.deps.onStatus(message);
      else if (message.type === "notice") this.notice.frame(message.notice);
      else if (message.type === "quote_error") {
        this.deps.onQuoteError(message.error);
        if (this.sent !== null) {
          // Asked again while this answer was on its way, such as once the account was credited: ask once more.
          const retry = this.sent.again;
          this.sent.refused = true;
          if (retry) this.sendQuotes();
        }
      }
    };
    socket.onclose = () => {
      if (generation === this.generation) this.fail("The connection to the server was closed.");
    };
    socket.onerror = () => {
      if (generation === this.generation) this.fail("The connection to the server failed.");
    };
  }

  /** The server sent otherwise what an earlier connection showed: what was shown and not confirmed is withdrawn, and the stream starts again after what was. */
  private contradicted(session: FrameSession, signer: SignerPair): void {
    const withdrawn = session.abandon();
    if (withdrawn.length > 0) this.deps.onUnconfirmed(withdrawnSpan(withdrawn, this.confirmedOffset()));
    this.fail(UNCONFIRMED, signer);
  }

  /** Passes on a log message once a chain point has confirmed it, to what only a confirmed message may change. */
  private confirmed(msg: string): void {
    const message = parseFrameMessage(msg);
    if (message?.type === "command") this.deps.onConfirmedCommand(message);
    else if (message?.type === "withdrawal") this.deps.onWithdrawal(message);
    else if (message?.type === "checkpoint") this.deps.onCheckpoint(message);
  }

  /** No valid frame or heartbeat for three intervals: stale until the next valid frame, on a fresh connection. */
  private armWatchdog(generation: number): void {
    if (this.watchdog !== null) this.deps.scheduler.clearTimeout(this.watchdog);
    this.watchdog = this.deps.scheduler.setTimeout(() => {
      if (generation === this.generation) this.fail("The server has stopped sending updates.");
    }, this.deps.heartbeatMs * STALE_AFTER_INTERVALS);
  }

  /**
   * Drops the connection and marks the feed stale. After a frame that fails, the node's attestation
   * is checked again, since an enclave restart changes the signing key; then the stream reopens after
   * what was confirmed, after a delay that doubles to 15 s while it keeps failing.
   */
  private fail(reason: string, signer?: SignerPair): void {
    if (this.stopped) return;
    this.generation++;
    this.windDown = null;
    this.connected = false;
    this.endSession();
    this.socket?.close();
    this.socket = null;
    this.clearTimers();
    // The feed stays stale through the reconnect attempts, until a verified frame arrives; it names the last time a chain point
    // confirmed, or the device's time when none has.
    this.setFeed("stale", this.confirmedTime ?? this.deps.nowMs());
    if (!this.reported) this.deps.onProblem(reason);
    this.reported = true;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, RECONNECT_MAX_MS);
    const reopen = () => {
      if (this.stopped) return;
      this.retry = this.deps.scheduler.setTimeout(() => void this.open(), delay);
    };
    if (signer !== undefined) void this.deps.trust.recheck(signer).then(reopen, reopen);
    else reopen();
  }
}
