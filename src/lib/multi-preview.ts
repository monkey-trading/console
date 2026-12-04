/** The server's preview of a basket's legs: asked a moment after they last changed and again every few seconds while they stay the same. */

import type { MultiPreviewRequest, MultiPreviewWire } from "./engine/multi-types";
import { previewKeyOf } from "./basket";

export const SETTLE_MS = 300;
export const REFRESH_MS = 3_000;

/** The answer a feed holds: the server's, `failed` when it could not give one, or null while none has come for the legs followed. */
export type PreviewAnswer<Wire> = Wire | "failed" | null;
export type MultiPreviewAnswer = PreviewAnswer<MultiPreviewWire>;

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
export class PreviewFeed<Req, Wire> {
  private current: PreviewAnswer<Wire> = null;
  private key: string | null = null;
  private stop: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly read: (request: Req) => Promise<Wire>, private readonly keyOf: (request: Req) => string, private readonly timers: PreviewTimers) {}

  get answer(): PreviewAnswer<Wire> { return this.current; }

  /** The answer, but only if it is for exactly `request`: a render for new legs, before `follow` has run, gets none. */
  answerFor(request: Req | null): PreviewAnswer<Wire> {
    return request !== null && this.key === this.keyOf(request) ? this.current : null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(value: PreviewAnswer<Wire>): void {
    this.current = value;
    for (const listener of this.listeners) listener();
  }

  /** Follows `request`, or nothing; the same legs again change nothing. */
  follow(request: Req | null): void {
    const key = request === null ? null : this.keyOf(request);
    if (key === this.key) return;
    this.key = key;
    this.stop?.();
    this.stop = null;
    if (this.current !== null) this.set(null);
    if (request === null) return;
    let live = true;
    let sent = 0;
    let shown = 0;
    const take = (n: number, value: PreviewAnswer<Wire>) => { if (live && n > shown) { shown = n; this.set(value); } };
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

/** The feed of a basket's preview. */
export class MultiPreviewFeed extends PreviewFeed<MultiPreviewRequest, MultiPreviewWire> {
  constructor(read: (request: MultiPreviewRequest) => Promise<MultiPreviewWire>, timers: PreviewTimers) {
    super(read, previewKeyOf, timers);
  }
}
