/** Tests that the Staking page's distribution history folds a streamed allocation in only once a chain point has confirmed it. */

import { describe, expect, it } from "vitest";

import { settle } from "../engine/test-kit";
import type { StreamMessage } from "../engine/types";
import { ACCOUNT, memoryStorage } from "../engine/wallet-kit";
import { authorizedTab } from "../store/live-kit";
import { DistributionHistoryReads } from "./history-reads";

const allocation: StreamMessage = { offset: "90:0", type: "command", seq: 90, ts: 1, cmd: { type: "tick" }, events: [{ type: "distribution_allocated", account: ACCOUNT, epoch: 12, amount: "5" }] };

describe("a streamed allocation", () => {
  it("is held only once a chain point confirms it, and never from a frame no point confirmed", async () => {
    const { client, store } = await authorizedTab(memoryStorage());
    client.historyPage = { events: [], next: null, retained_from_ms: null };
    const reads = new DistributionHistoryReads(store);
    const stop = reads.start(() => false);
    await settle();
    client.deliver(allocation, false);
    expect(reads.getSnapshot().data.rows).toEqual([]);
    client.confirm(allocation);
    expect(reads.getSnapshot().data.rows.map((row) => row.epoch)).toEqual([12]);
    stop();
  });
});
