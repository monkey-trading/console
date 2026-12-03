/**
 * What keeps the Funding page's list of waiting deposits current (monkey-trading/console#582), apart from the page so its
 * timing can be tested. The list is loaded when the page opens and when the stream comes live from its first connection or
 * a gap, which it resumes past, each time again `CATCH_UP_MS` later whatever happens between, by when the history index
 * has taken what the stream carried before; in between only the account's stream events change it, in order behind any
 * load. A failed read owes a load, retried after a backoff until one succeeds in full. A retry or catch-up that comes to
 * run while the tab is hidden waits until it is visible.
 */

import type { FeedStatus } from "./engine/attestation";
import type { StreamMessage } from "./engine/types";
import { EMPTY_VIEW, afterCredit, concernsWaiting, creditsAccount, failedRead, feedReturned, loadWaiting, withEvents, type WaitingReads, type WaitingView } from "./deposit-wait-reads";

export const FIRST_RETRY_MS = 5_000;
export const MAX_RETRY_MS = 120_000;
/** How long after a load on open or on the stream's return it is made again, by when the history index has taken what the stream carried before. */
export const CATCH_UP_MS = 10_000;

/** The timers and the tab's visibility the follower runs on. */
export interface FollowClock {
  setTimeout(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout> | undefined): void;
  hidden(): boolean;
}

/** Follows `account`'s list from `feed`, the stream's state now, telling `publish` each list; `stop` ends it. */
export class WaitingFollower {
  private view = EMPTY_VIEW;
  private live = true;
  private failures = 0;
  private catchUp: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** Whether a timed load came to run while the tab was hidden, and runs once it is visible. */
  private waiting = false;
  /** The steps in order: a load and the events that arrive during it apply one after another. */
  private steps: Promise<void> = Promise.resolve();

  constructor(
    private readonly reads: WaitingReads,
    private readonly account: string,
    private feed: FeedStatus,
    private readonly clock: FollowClock,
    private readonly publish: (view: WaitingView) => void,
  ) {
    this.loadAndCatchUp();
  }

  /** What every step has applied so far, once they have run: for tests. */
  settled(): Promise<WaitingView> {
    return this.steps.then(() => this.view);
  }

  /** A command from the stream: its waiting and held events for the account set rows, and a credit reads the routes again. */
  onMessage(message: StreamMessage): void {
    if (!concernsWaiting(this.account, message.events)) return;
    const credited = creditsAccount(this.account, message.events);
    this.run(async () => {
      const next = withEvents(this.view, this.account, message.seq, message.events);
      if (!credited) return next;
      // A credit's read that fails keeps the rows the command's own events set.
      return afterCredit(this.reads, this.account, next).catch(() => failedRead(next));
    }, credited);
  }

  /** The stream's state: live again from its first connection or a gap, the list is loaded. */
  onFeed(status: FeedStatus): void {
    const was = this.feed;
    this.feed = status;
    if (feedReturned(was, status)) this.loadAndCatchUp();
  }

  /** The tab is visible again: a timed load that came to run while it was hidden runs now. */
  onVisible(): void {
    if (this.clock.hidden() || !this.waiting) return;
    this.waiting = false;
    this.timedLoad();
  }

  stop(): void {
    this.live = false;
    this.clock.clearTimeout(this.catchUp);
    this.clock.clearTimeout(this.retry);
  }

  /** A load now and its catch-up `CATCH_UP_MS` later, whatever happens between them. */
  private loadAndCatchUp(): void {
    this.run(() => loadWaiting(this.reads, this.account, this.view), true);
    this.clock.clearTimeout(this.catchUp);
    this.catchUp = this.clock.setTimeout(() => this.timedLoad(), CATCH_UP_MS);
  }

  private timedLoad(): void {
    this.run(() => loadWaiting(this.reads, this.account, this.view), true, true);
  }

  /** Runs `step` after those before it; after a step that read the server, an owed load is retried after the backoff. */
  private run(step: () => Promise<WaitingView>, readsServer: boolean, timed = false): void {
    this.steps = this.steps.then(async () => {
      if (!this.live) return;
      if (timed && this.clock.hidden()) {
        this.waiting = true;
        return;
      }
      try {
        this.view = await step();
      } catch {
        this.view = failedRead(this.view);
      }
      if (!this.live) return;
      this.publish(this.view);
      if (!readsServer) return;
      this.clock.clearTimeout(this.retry);
      this.failures = this.view.reload ? this.failures + 1 : 0;
      if (this.failures > 0) this.retry = this.clock.setTimeout(() => this.timedLoad(), Math.min(FIRST_RETRY_MS * 2 ** (this.failures - 1), MAX_RETRY_MS));
    });
  }
}
