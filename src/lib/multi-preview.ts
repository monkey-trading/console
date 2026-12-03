/** The server's preview of a basket's legs: asked a moment after they last changed and again every few seconds while they stay the same. */

import type { MultiPreviewRequest, MultiPreviewWire } from "./engine/multi-types";
import { previewKeyOf } from "./basket";

export const SETTLE_MS = 300;
export const REFRESH_MS = 3_000;

export type MultiPreviewAnswer = MultiPreviewWire | "failed" | null;

export interface PreviewTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/**
 * Holds the answer for the legs it follows. A change of legs, including to none, drops the answer at once, so an answer for earlier legs
 * is never shown again for the same legs returned to: only one asked for after the change is. Reads overlap, and one that answers
 * after a newer one is dropped, so an older price never replaces a newer one.
 */
export class MultiPreviewFeed {
  private current: MultiPreviewAnswer = null;
  private key: string | null = null;
  private stop: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly read: (request: MultiPreviewRequest) => Promise<MultiPreviewWire>, private readonly timers: PreviewTimers) {}

  get answer(): MultiPreviewAnswer { return this.current; }

  /** The answer, but only if it is for exactly `request`: a render for new legs, before `follow` has run, gets none. */
  answerFor(request: MultiPreviewRequest | null): MultiPreviewAnswer {
    return request !== null && this.key === previewKeyOf(request) ? this.current : null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(value: MultiPreviewAnswer): void {
    this.current = value;
    for (const listener of this.listeners) listener();
  }

  /** Follows `request`, or nothing; the same legs again change nothing. */
  follow(request: MultiPreviewRequest | null): void {
    const key = request === null ? null : previewKeyOf(request);
    if (key === this.key) return;
    this.key = key;
    this.stop?.();
    this.stop = null;
    if (this.current !== null) this.set(null);
    if (request === null) return;
    let live = true;
    let sent = 0;
    let shown = 0;
    const take = (n: number, value: MultiPreviewAnswer) => { if (live && n > shown) { shown = n; this.set(value); } };
    const ask = () => { const n = ++sent; void this.read(request).then((value) => take(n, value), () => take(n, "failed")); };
    const first = this.timers.setTimeout(ask, SETTLE_MS);
    const again = this.timers.setInterval(ask, REFRESH_MS);
    this.stop = () => { live = false; this.timers.clearTimeout(first); this.timers.clearInterval(again); };
  }

  /** Ends the reads. */
  close(): void {
    this.stop?.();
    this.stop = null;
    this.key = null;
  }
}
