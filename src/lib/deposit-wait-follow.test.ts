import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineEvent } from "./engine/event-types";
import type { HistoryEvent, HistoryPage, StreamMessage } from "./engine/types";
import { CATCH_UP_MS, FIRST_RETRY_MS, WaitingFollower, type FollowClock } from "./deposit-wait-follow";
import type { WaitingReads, WaitingView } from "./deposit-wait-reads";

const ACCOUNT = "0x00000000000000000000000000000000000000a1";

/** A waiting event of the deposit `chainRef` at command `seq`, as the history serves it. */
const waited = (chainRef: string, seq: number): HistoryEvent => ({ type: "deposit_pending", chain_ref: chainRef, account: ACCOUNT, payer: ACCOUNT, amount: "250", reason: "payer_unknown", cursor: `${seq}:0`, ts: seq });

/** A server whose history and routes the test changes as it goes: `history` the indexed events, `routes` what each reference is now, `failing` the routes that fail. */
function server() {
  const state = { history: [] as HistoryEvent[], waiting: new Set<string>(), failing: new Set<string>(), historyFails: false, loads: 0, routeReads: 0, gate: null as Promise<void> | null };
  const reads: WaitingReads = {
    history: async (_address, params) => {
      if (params.kind === "deposit_pending") state.loads += 1;
      if (state.historyFails) throw new Error("busy");
      return { events: state.history.filter((event) => event.type === params.kind), next: null, retained_from_ms: null } satisfies HistoryPage;
    },
    pendingDeposit: async (chainRef) => {
      state.routeReads += 1;
      if (state.gate !== null) await state.gate;
      if (state.failing.has(chainRef)) throw new Error("busy");
      return state.waiting.has(chainRef) ? { account: ACCOUNT, payer: ACCOUNT, amount: "250", chain_ref: chainRef } : null;
    },
    heldDeposit: async () => null,
  };
  return { state, reads };
}

/** A command carrying `events`, as the stream sends it. */
const message = (seq: number, events: EngineEvent[]): StreamMessage => ({ offset: String(seq), type: "command", seq, ts: seq, cmd: { type: "tick" } as StreamMessage["cmd"], events });
const credit: EngineEvent = { type: "deposited", account: ACCOUNT, amount: "1000" };

describe("WaitingFollower", () => {
  let hidden = false;
  const clock: FollowClock = { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer), hidden: () => hidden };
  const shown = (view: WaitingView) => view.rows.map((row) => row.chainRef);

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
  });
  afterEach(() => vi.useRealTimers());

  it("loads on open and again at the catch-up, which finds a deposit the index took late", async () => {
    const { state, reads } = server();
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    expect(shown(await follower.settled())).toEqual([]);
    // The deposit's event reached the stream before the page opened, and the index after the first load.
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS);
    expect([shown(await follower.settled()), state.loads]).toEqual([["0xa:1"], 2]);
    follower.stop();
  });

  it("keeps the catch-up when a failure and its retry come between", async () => {
    const { state, reads } = server();
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    state.history = [waited("0xb:0", 3)];
    state.waiting.add("0xb:0");
    await follower.settled();
    // A credit whose route reading fails owes a load, retried at 5 s and succeeding.
    state.failing.add("0xb:0");
    await vi.advanceTimersByTimeAsync(1_000);
    follower.onMessage(message(10, [credit]));
    await follower.settled();
    state.failing.clear();
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
    expect((await follower.settled()).stale).toBe(false);
    // The deposit the gap left out reaches the index after the retry; the catch-up at 10 s still runs and finds it.
    state.history = [waited("0xa:1", 8), ...state.history];
    state.waiting.add("0xa:1");
    const before = state.loads;
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS - 1_000 - FIRST_RETRY_MS);
    expect([state.loads - before, shown(await follower.settled())]).toEqual([1, ["0xa:1", "0xb:0"]]);
    follower.stop();
  });

  it("holds a timed load that comes to run while the tab is hidden until it is visible", async () => {
    const { state, reads } = server();
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    await follower.settled();
    // A credit's slow route reading is under way when the catch-up falls due, and the tab is hidden before the catch-up runs.
    let release = () => {};
    state.gate = new Promise((resolve) => (release = resolve));
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS - 1);
    follower.onMessage(message(10, [credit]));
    await vi.advanceTimersByTimeAsync(1);
    hidden = true;
    state.gate = null;
    release();
    const loads = state.loads;
    await follower.settled();
    expect(state.loads).toBe(loads);
    hidden = false;
    follower.onVisible();
    await follower.settled();
    expect(state.loads).toBe(loads + 1);
    follower.stop();
  });

  it("loads when the stream comes live from a gap, and not while it stays live", async () => {
    const { state, reads } = server();
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    expect(shown(await follower.settled())).toEqual(["0xa:1"]);
    follower.onFeed("live");
    await follower.settled();
    expect(state.loads).toBe(1);
    // A credit during the gap, which the stream never carries: the return's load drops the deposit.
    state.waiting.delete("0xa:1");
    follower.onFeed("stale");
    follower.onFeed("live");
    expect([shown(await follower.settled()), state.loads]).toEqual([[], 2]);
    follower.stop();
  });

  it("retries an owed load after a failed reload though a credit's reading succeeds in between", async () => {
    const { state, reads } = server();
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    await follower.settled();
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS);
    // The return's load fails; a credit arrives before its retry, and is a load, which finds the deposit held back by the gap.
    state.historyFails = true;
    follower.onFeed("stale");
    follower.onFeed("live");
    expect((await follower.settled()).reload).toBe(true);
    state.historyFails = false;
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    follower.onMessage(message(10, [credit]));
    expect(await follower.settled()).toMatchObject({ rows: [{ chainRef: "0xa:1" }], reload: false, stale: false });
    follower.stop();
  });

  it("applies the account's events in order behind a load under way", async () => {
    const { state, reads } = server();
    let release = () => {};
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    state.gate = new Promise((resolve) => (release = resolve));
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    follower.onMessage(message(9, [{ type: "deposit_held", chain_ref: "0xa:1", account: ACCOUNT, payer: ACCOUNT, amount: "250", reason: "payer_sanctioned" }]));
    state.gate = null;
    release();
    expect((await follower.settled()).rows).toMatchObject([{ chainRef: "0xa:1", held: true, reason: "payer_sanctioned" }]);
    follower.stop();
  });

  it("keeps the rows a command's events set when the load its credit calls for fails", async () => {
    const { state, reads } = server();
    state.historyFails = true;
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, () => {});
    expect((await follower.settled()).reload).toBe(true);
    // One command credits the account and sets another deposit waiting, while the history still cannot be read.
    const custody: EngineEvent = { type: "custody_deposit_changed", receipt: { deposit_id: 4, amount: "1000", beneficiary: { kind: "trader", account: ACCOUNT } } };
    follower.onMessage(message(12, [custody, { type: "deposit_pending", chain_ref: "0xc:0", account: ACCOUNT, payer: ACCOUNT, amount: "500", reason: "source_unavailable" }]));
    expect(await follower.settled()).toMatchObject({ rows: [{ chainRef: "0xc:0", reason: "source_unavailable" }], stale: true, reload: true });
    follower.stop();
  });

  it("publishes nothing once it stops, though a read was under way", async () => {
    const { state, reads } = server();
    state.history = [waited("0xa:1", 5)];
    state.waiting.add("0xa:1");
    let release = () => {};
    state.gate = new Promise((resolve) => (release = resolve));
    const published: WaitingView[] = [];
    const follower = new WaitingFollower(reads, ACCOUNT, "live", clock, (view) => published.push(view));
    await vi.waitFor(() => expect(state.routeReads).toBe(1));
    follower.stop();
    release();
    await follower.settled();
    expect(published).toEqual([]);
  });
});
