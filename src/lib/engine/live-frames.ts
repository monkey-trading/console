/**
 * One signed stream connection's chain points, as `docs/api.md`'s "Signed frames" asks of a client: a
 * frame is shown once its ECDSA signature verifies and held as final once a chain point covers it; the
 * oldest unconfirmed frame's deadline runs on a timer, so a silent connection fails too; and when a
 * connection ends, the next resumes after the newest confirmed log message and must send what was shown
 * after it again unchanged.
 */

import { atOrPast, position } from "./log-scan";
import type { Scheduler } from "./live-stream";
import type { FrameChecker, Verdict } from "./verifier";

/** How long after the last verified frame a new connection still resumes after the confirmed offset, in milliseconds; past it, the log the gap holds is not read again, and the store reads the figures instead. */
export const RESUME_WINDOW_MS = 60_000;

/** A log message shown and not yet confirmed: its offset and its JSON text as signed. */
export interface Shown {
  offset: string;
  msg: string;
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

/** The query that resumes the stream for `resume` at `nowMs`, and what it withdraws: the shown messages it cannot have sent again. */
export function resumeQuery(resume: Resume | null, nowMs: number): { query: string; withdrawn: readonly Shown[] } {
  if (resume === null) return { query: "", withdrawn: [] };
  if (nowMs - resume.lastFrameMs > RESUME_WINDOW_MS) return { query: "", withdrawn: resume.shown };
  if (resume.after !== null) return { query: `&after=${resume.after}`, withdrawn: [] };
  // Nothing confirmed yet: the shown messages are sent again from their first seq on.
  const first = resume.shown[0];
  return first === undefined ? { query: "", withdrawn: [] } : { query: `&from=${position(first.offset)[0]}`, withdrawn: [] };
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

/** One connection's frames against its checker, opened to resume `resume`. */
export class FrameSession {
  /** Shown by an earlier connection after the resume point and not yet sent again by this one, oldest first. */
  private held: Shown[];
  /** Shown since the last chain point, oldest first, resent ones included. */
  private shown: Shown[] = [];
  private after: string | null;
  private deadline: unknown = null;

  constructor(
    private readonly frames: FrameChecker,
    resume: Resume | null,
    private readonly deps: { scheduler: Scheduler; monotonicMs(): number; heartbeatMs: number; onDeadline(reason: string): void },
  ) {
    this.held = resume === null ? [] : [...resume.shown];
    this.after = resume?.after ?? null;
  }

  /** Checks the frame `text` at its arrival. */
  verify(text: string): Verdict<{ msg: string }> {
    return this.settled(this.frames.verify(text, this.deps.monotonicMs()));
  }

  /** Checks the bare chain point `text` at its arrival. */
  confirmPoint(text: string): Verdict<object> {
    return this.settled(this.frames.confirmPoint(text, this.deps.monotonicMs()));
  }

  /**
   * The log message at `offset`, verified on this connection: `again` when it is the next one an earlier connection showed and is sent
   * unchanged, so it is not shown twice; `differs` when that one is sent otherwise or not at all; `new` otherwise.
   */
  resent(offset: string, msg: string): Resent {
    const next = this.held[0];
    // Sent from the first held message's seq on, the messages of that seq before it were not shown.
    if (next !== undefined && !atOrPast(position(offset), position(next.offset))) return this.show(offset, msg, "new");
    if (next === undefined) return this.show(offset, msg, "new");
    if (next.offset !== offset || next.msg !== msg) return "differs";
    this.held.shift();
    return this.show(offset, msg, "again");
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

  private show(offset: string, msg: string, resent: Resent): Resent {
    if (this.frames.waiting()) this.shown.push({ offset, msg });
    else this.confirm();
    return resent;
  }

  /** After a check: everything verified so far is confirmed once nothing waits, and the deadline runs while something does. */
  private settled<T extends object>(verdict: Verdict<T>): Verdict<T> {
    if (!verdict.ok) this.disarm();
    else if (!this.frames.waiting()) this.confirm();
    else if (this.deadline === null) this.arm(this.deps.heartbeatMs + 2_000 + 1);
    return verdict;
  }

  private confirm(): void {
    this.after = this.frames.confirmedOffset() ?? this.after;
    this.shown = [];
    this.disarm();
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
