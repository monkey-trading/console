/** Tests for reading a feed again at once, which a page's own request asks for once it is answered. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineError } from "../engine/client";
import type { FeedSpec } from "./house-stats";
import { setup } from "./live-fake";

const spec = (key: string, everyMs: number, reads: string[]): FeedSpec<number> => ({ key, everyMs, read: async () => { reads.push(key); return reads.length; } });

describe("refreshing a feed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("reads a followed feed again at once, ahead of its pace, and reads nothing for a feed nobody follows", async () => {
    const { store } = setup();
    const reads: string[] = [];
    store.houseStats.setOpen(true);
    store.houseStats.follow(spec("a", 60_000, reads));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual(["a"]);
    store.houseStats.refresh("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual(["a", "a"]);
    store.houseStats.refresh("nobody follows this");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);
  });

  it("keeps a refresh asked while a read is running, and reads again as soon as that read ends", async () => {
    const { store } = setup();
    const reads: string[] = [];
    let finish: () => void = () => undefined;
    const slow: FeedSpec<number> = { key: "slow", everyMs: 60_000, read: async () => { reads.push("slow"); if (reads.length === 1) await new Promise<void>((resolve) => { finish = resolve; }); return reads.length; } };
    store.houseStats.setOpen(true);
    store.houseStats.follow(slow);
    await vi.advanceTimersByTimeAsync(0);
    store.houseStats.refresh("slow");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual(["slow"]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual(["slow", "slow"]);
    // The refresh is spent: the next read is a full pace on.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(reads).toHaveLength(2);
  });

  it("reads a feed that is backing off after a failure at once when asked, and a read that fails again backs off from there", async () => {
    const { store } = setup();
    const reads: string[] = [];
    const failing: FeedSpec<number> = { key: "failing", everyMs: 5_000, read: async () => { reads.push("failing"); throw new EngineError(500, "failed"); } };
    store.houseStats.setOpen(true);
    store.houseStats.follow(failing);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(1);
    // The first failure backs off 10 s; the refresh reads at once, and its failure backs off 20 s from then.
    await vi.advanceTimersByTimeAsync(2_000);
    store.houseStats.refresh("failing");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toHaveLength(3);
  });

  it("recovers a feed at once when the refreshed read succeeds", async () => {
    const { store } = setup();
    let failing = true;
    const reads: string[] = [];
    const flaky: FeedSpec<number> = { key: "flaky", everyMs: 5_000, read: async () => { reads.push("flaky"); if (failing) throw new EngineError(500, "failed"); return 1; } };
    store.houseStats.setOpen(true);
    store.houseStats.follow(flaky);
    await vi.advanceTimersByTimeAsync(0);
    failing = false;
    store.houseStats.refresh("flaky");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);
    expect(store.houseStats.state<number>("flaky").status).toBe("ready");
  });

  it("keeps the backoff of a read that is running and fails, whatever refresh was asked while it ran", async () => {
    const { store } = setup();
    const reads: string[] = [];
    let fail: (error: Error) => void = () => undefined;
    const slow: FeedSpec<number> = { key: "slow-failing", everyMs: 5_000, read: () => new Promise<number>((_, reject) => { reads.push("slow-failing"); fail = reject; }) };
    store.houseStats.setOpen(true);
    store.houseStats.follow(slow);
    await vi.advanceTimersByTimeAsync(0);
    store.houseStats.refresh("slow-failing");
    fail(new EngineError(500, "failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toHaveLength(2);
  });
});
