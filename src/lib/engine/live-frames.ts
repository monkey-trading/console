/**
 * One signed stream connection's chain points, as `docs/api.md`'s "Signed frames" asks of a client: a
 * frame is shown once its ECDSA signature verifies and held as final once a chain point covers it, when
 * what only a confirmed log message may change (the house's parameters, checkpoints, authorizations) takes it; the
 * oldest unconfirmed frame's deadline runs on a timer, so a silent connection fails too; and when a
 * connection ends, the next resumes after the newest confirmed log message and must send what was shown
 * after it again unchanged, or what was shown is withdrawn. Nothing unconfirmed steers where a stream resumes.
 */

import type { Evidence, HistoryEvidence } from "./history-evidence";
import { atOrPast, position } from "./log-scan";
import type { Scheduler } from "./live-stream";
import type { AnswerHistory, FrameChecker, Verdict } from "./verifier";
import { parseSignedFrame, type SignedFrame } from "./wire";

/** How long after the last verified frame a new connection still resumes after the confirmed offset, in milliseconds; past it, the log the gap holds is not read again, and the store reads the figures instead. */
export const RESUME_WINDOW_MS = 60_000;

/** A log message shown and not yet confirmed: its offset, its JSON text as signed, and for a command the time it was shown at, its own bounded by its frame's. */
export interface Shown {
  offset: string;
  msg: string;
  ts: number | null;
}

/** Where the next connection resumes, and what it must send again: the log messages shown after `after` that no chain point confirmed. */
export interface Resume {
  /** The offset of the newest log message a chain point confirmed; null before one. */
  after: string | null;
  shown: readonly Shown[];
  /** When the last frame was verified, on the device clock. */
  lastFrameMs: number;
}

/** What a resent or new log message comes to: shown now, already shown and sent again unchanged, or sent otherwise than it was shown. */
export type Resent = "new" | "again" | "differs";

/**
 * The query that resumes the stream for `resume` at `nowMs`, and what it withdraws: the shown messages it cannot send again. Only a
 * confirmed offset resumes a stream; with none, or past the window, it starts at the live end and the store reads the rest again.
 */
export function resumeQuery(resume: Resume | null, nowMs: number): { query: string; withdrawn: readonly Shown[] } {
  if (resume === null) return { query: "", withdrawn: [] };
  if (resume.after === null || nowMs - resume.lastFrameMs > RESUME_WINDOW_MS) return { query: "", withdrawn: resume.shown };
  return { query: `&after=${resume.after}`, withdrawn: [] };
}

/**
 * What withdrawing `shown` takes away: their offsets, and the earliest time a command among them was shown at, null when none is a
 * command. A message at or before `confirmed`, the newest offset a chain point confirmed, is never taken away.
 */
export function withdrawnSpan(shown: readonly Shown[], confirmed: string | null): { offsets: string[]; fromMs: number | null } {
  const lost = confirmed === null ? shown : shown.filter((s) => !atOrPast(position(confirmed), position(s.offset)));
  const times = lost.flatMap(({ ts }) => (ts === null ? [] : [ts]));
  return { offsets: lost.map((s) => s.offset), fromMs: times.length === 0 ? null : Math.min(...times) };
}

/** The resume a connection that opens at the live end starts from: nothing shown, but the newest offset a chain point confirmed stays its floor. */
export function liveEnd(resume: Resume | null): Resume | null {
  return resume?.after == null ? null : { after: resume.after, shown: [], lastFrameMs: resume.lastFrameMs };
}

/** Whether `text` is a bare chain point, which a client routes by its top-level `type` before reading anything as a frame. */
export function isBarePoint(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && (value as { type?: unknown }).type === "point";
  } catch {
    return false;
  }
}

/**
 * Returns the evidence of the last verified frame with the ML-DSA signature of the bare chain point that covers it.
 * That signature signs the last frame's digest.
 * Returns null when no frame was verified, or when the point carries no signature.
 */
export function coveredBy(last: Evidence | null, point: string): Evidence | null {
  if (last === null) return null;
  try {
    const { pq } = JSON.parse(point) as { pq?: unknown };
    return typeof pq === "string" ? { ...last, signatures: { ...last.signatures, pq } } : null;
  } catch {
    return null;
  }
}

/** Returns the evidence of `frame`, which verified and identified the history `named`, received on the connection of `path` and signed by the key `signer`. */
export function frameEvidence(frame: SignedFrame, named: AnswerHistory, path: string, signer: Evidence["signer"]): Evidence {
  return { source: { kind: "frame", pathAndQuery: path, n: frame.n }, timeMs: frame.time, signer, history: named, signatures: { ecdsa: frame.sig, pq: frame.pq ?? null } };
}

/** What `holdRefused` holds and needs: where evidence goes, the connection's path and signer key, and the last frame the connection verified, which a bare chain point covers. */
export interface RefusedHold {
  evidence: HistoryEvidence;
  path: string;
  signer: Evidence["signer"];
  last: Evidence | null;
}

/** Whether the frame is a heartbeat, which a connection whose signer is rejected may still read. */
const isHeartbeat = (frame: SignedFrame): boolean => {
  try {
    return (JSON.parse(frame.msg) as { type?: unknown }).type === "heartbeat";
  } catch {
    return false;
  }
};

/**
 * Holds the chain point `text` as evidence when its connection is ending, because the vault rejected the signer or `scanForMarks` was cancelled.
 * The signature stays valid, so the history stays evidence against the signer's key.
 * This function verifies `text` with the frame checker alone and never calls `FrameSession`, so nothing from `text` reaches the screen.
 * A chain point is a bare point or a frame with an ML-DSA signature.
 * A frame with an ML-DSA signature is held with the history it identifies.
 * A bare point identifies no history, so it adds its ML-DSA signature to `hold.last`, the last frame this connection verified, and adds nothing when that is null.
 * Anything that does not verify is held nowhere.
 * Returns whether the connection may go on reading, which it may only after a heartbeat between chain points.
 * Any other message ends it at once.
 */
export function holdRefused(frames: FrameChecker, text: string, nowMs: number, hold: RefusedHold): boolean {
  if (isBarePoint(text)) {
    const covered = frames.confirmPoint(text, nowMs).ok ? coveredBy(hold.last, text) : null;
    if (covered !== null) hold.evidence.record(covered);
    return false;
  }
  const frame = parseSignedFrame(text);
  if (frame === null || (frame.pq === undefined && !isHeartbeat(frame)) || !frames.verify(text, nowMs).ok) return false;
  const named = frames.history();
  if (named === null) return false;
  hold.last = frameEvidence(frame, named, hold.path, hold.signer);
  if (frame.pq === undefined) return true;
  hold.evidence.record(hold.last);
  return false;
}

/** One connection's frames against its checker, opened to resume `resume`. */
export class FrameSession {
  /** Shown by an earlier connection after the resume point and not yet sent again by this one, oldest first. */
  private held: Shown[];
  /** Shown since the last chain point, oldest first, resent ones included. */
  private shown: Shown[] = [];
  private after: string | null;
  /** The newest offset taken on this connection or confirmed before it: every later message's must be after it. */
  private last: string | null;
  private deadline: unknown = null;

  constructor(
    private readonly frames: FrameChecker,
    resume: Resume | null,
    private readonly deps: {
      scheduler: Scheduler; monotonicMs(): number; heartbeatMs: number; onDeadline(reason: string): void;
      /** A chain point confirmed every frame taken so far, with the log messages it confirmed, oldest first, resent ones included. */
      onConfirmed(confirmed: readonly Shown[]): void;
    },
  ) {
    this.held = resume === null ? [] : [...resume.shown];
    this.after = this.last = resume?.after ?? null;
  }

  /** Checks the frame `text` at its arrival; nothing it confirms is passed on until the caller takes the frame (`take`). */
  verify(text: string): Verdict<{ msg: string }> {
    const verdict = this.frames.verify(text, this.deps.monotonicMs());
    if (!verdict.ok) this.disarm();
    else if (this.frames.waiting() && this.deadline === null) this.arm(this.deps.heartbeatMs + 2_000 + 1);
    return verdict;
  }

  /** Checks the bare chain point `text` at its arrival, which the caller sends only once its signer still stands; it confirms every frame taken. */
  confirmPoint(text: string): Verdict<object> {
    const verdict = this.frames.confirmPoint(text, this.deps.monotonicMs());
    if (!verdict.ok) this.disarm();
    else this.confirm();
    return verdict;
  }

  /**
   * Takes the frame just verified, once the caller's own checks of it pass, with its log message, if it carries one: `again` when that
   * is the next one an earlier connection showed and is sent unchanged, so it is not shown twice; `differs` when that one is sent
   * otherwise or not at all, or the offset is not after the last one taken; `new` otherwise. A chain point confirms the frame then.
   */
  take(log: Shown | null): Resent {
    let resent: Resent = "new";
    if (log !== null) {
      if (this.last !== null && atOrPast(position(this.last), position(log.offset))) return "differs";
      const next = this.held[0];
      if (next !== undefined && (next.offset !== log.offset || next.msg !== log.msg)) return "differs";
      this.last = log.offset;
      // A resent message keeps the time the earlier connection showed it at.
      this.shown.push(next ?? log);
      if (next !== undefined) {
        this.held.shift();
        resent = "again";
      }
    }
    if (!this.frames.waiting()) this.confirm();
    return resent;
  }

  /** What was shown and not yet confirmed, on this connection and the one it resumes. */
  pending(): Shown[] {
    return [...this.shown, ...this.held];
  }

  /** Whether the server's head, as a heartbeat names it, is before a message an earlier connection showed, which it then never logged. */
  beyondHead(head: string | null): boolean {
    const next = this.held[0];
    return next !== undefined && (head === null || !atOrPast(position(head), position(next.offset)));
  }

  /** Gives up what was shown and not confirmed, on this connection and the one it resumes, which the server contradicted. */
  abandon(): Shown[] {
    const shown = [...this.shown, ...this.held];
    this.shown = [];
    this.held = [];
    return shown;
  }

  /** The offset of the newest log message a chain point confirmed, on this connection or the one it resumes; null before one. */
  get confirmedOffset(): string | null {
    return this.after;
  }

  /** Where the next connection resumes once this one ends; the checker is released. */
  end(lastFrameMs: number): Resume {
    this.disarm();
    this.frames.free();
    return { after: this.after, shown: [...this.shown, ...this.held], lastFrameMs };
  }

  private confirm(): void {
    const confirmed = this.shown;
    // The newest message taken, never one the point covers that the stream then refused.
    this.after = confirmed.at(-1)?.offset ?? this.after;
    this.shown = [];
    this.disarm();
    this.deps.onConfirmed(confirmed);
  }

  /** Checks the oldest unconfirmed frame's deadline in `ms`, and again shortly after while it holds. */
  private arm(ms: number): void {
    this.deadline = this.deps.scheduler.setTimeout(() => {
      this.deadline = null;
      const checked = this.frames.check(this.deps.monotonicMs());
      if (!checked.ok) this.deps.onDeadline(checked.reason);
      else if (this.frames.waiting()) this.arm(100);
    }, ms);
  }

  private disarm(): void {
    if (this.deadline !== null) this.deps.scheduler.clearTimeout(this.deadline);
    this.deadline = null;
  }
}
