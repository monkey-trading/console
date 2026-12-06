/** Tests for what a live store reports, reads and shows around a read-only account, a node outage and the stream's recovery. */

import { describe, expect, it } from "vitest";

import { settle } from "../engine/test-kit";
import { UntrustedError } from "../engine/trust";
import type { StreamMessage } from "../engine/types";
import { cancelOrder, connectWallet, deposit } from "./actions";
import { BTC, setup } from "./live-fake";

const tick = (ts: number): StreamMessage => ({ offset: "1:0", type: "command", seq: 1, ts, cmd: { type: "tick" } as StreamMessage["cmd"], events: [] });

describe("a read-only account", () => {
  it("is marked read-only, and an action names that as the cause without reading a nonce", async () => {
    const { client, store } = setup();
    let nonces = 0;
    client.nonce = async () => { nonces++; return { next_nonce: 0 }; };
    store.start(0);
    await settle();
    await connectWallet(store, "watch", true);
    client.listener?.({ type: "feed", status: "live" });
    expect(store.getSnapshot().wallet?.readOnly).toBe(true);
    await cancelOrder(store, 1);
    expect(store.getSnapshot().notices.orders?.text).toBe("You cannot sign at the moment because you are viewing this account in read-only mode.");
    await deposit(store, 10n);
    expect(store.getSnapshot().notices.deposit?.text).toBe("You cannot deposit at the moment because you are viewing this account in read-only mode.");
    expect(nonces).toBe(0);
  });
});

describe("a node outage at load", () => {
  it("is not reported again by the account read that waits on the same trust check", async () => {
    const { client, store } = setup();
    client.eligibility = async () => { throw new UntrustedError("The server has not yet been verified."); };
    store.start(0);
    await settle();
    await connectWallet(store, "watch", true);
    expect(store.getSnapshot().notices).toEqual({});
  });

  it("still reports a wallet that fails to connect for another reason", async () => {
    const { client, store } = setup();
    client.eligibility = async () => { throw new Error("The server did not respond."); };
    await connectWallet(store, "watch", true);
    expect(store.getSnapshot().notices).toMatchObject({ accountRead: { tone: "error", text: expect.stringContaining("The server did not respond.") } });
  });
});

describe("the stream's first frame", () => {
  it("reads the account and its history once, for an event between the first reads and the stream's start", async () => {
    const { client, store } = setup();
    let histories = 0;
    client.history = async () => { histories++; return { events: [], next: null, retained_from_ms: null }; };
    store.start(0);
    await settle();
    await connectWallet(store, "watch", true);
    const base = histories;
    client.listener?.({ type: "feed", status: "live" });
    await settle();
    expect(histories).toBe(base + 1);
    client.listener?.({ type: "feed", status: "live" });
    await settle();
    expect(histories).toBe(base + 1);
  });
});

describe("a recovery led by a heartbeat", () => {
  it("plots the recovered mark at the heartbeat's node time, leaving the pre-outage candle as it was", async () => {
    const { client, store } = setup();
    store.start(0);
    await settle();
    const before = Date.UTC(2026, 9, 29, 12, 0, 30);
    client.onMessage?.(tick(before));
    await settle();
    client.listener?.({ type: "feed", status: "live", time: before });
    client.listener?.({ type: "feed", status: "stale" });
    client.markets = async () => [{ ...BTC, mark: "200000" }];
    const after = before + 10 * 60_000;
    client.listener?.({ type: "feed", status: "live", time: after });
    await settle();
    const bars = store.getSnapshot().bars[1]?.["1m"] ?? [];
    expect(bars).toHaveLength(2);
    expect(bars[0]).toMatchObject({ time: Math.floor(before / 60_000) * 60, close: 100_000 });
    expect(bars[1]).toMatchObject({ time: Math.floor(after / 60_000) * 60, close: 200_000 });
    expect(store.getSnapshot().now).toBe(after);
  });
});

describe("a resumed connection's catch-up", () => {
  it("moves the node clock forward with each message, never back to an older one sent again after an interruption", async () => {
    const { client, store } = setup();
    store.start(0);
    await settle();
    const live = Date.UTC(2026, 9, 29, 12, 0, 30);
    client.listener?.({ type: "feed", status: "live", time: live });
    client.onMessage?.(tick(live - 5_000));
    expect(store.getSnapshot().now).toBe(live);
    client.onMessage?.(tick(live + 1_000));
    expect(store.getSnapshot().now).toBe(live + 1_000);
  });
});
