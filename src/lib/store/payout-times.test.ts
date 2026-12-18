/** Tests for when the vault pays a signed withdrawal (monkey-trading/console#637): inside its snapshot's review period, past the vault's daily limit, and payable now. */

import { encodeAbiParameters, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";

import type { PayoutsPage, SignedWithdrawal } from "../engine/types";
import { connected } from "./live-kit";
import { formatStamp } from "../time";
import { pendingWords } from "./payout-words";
import { awaitsPayableTime, mergeTimes, timesNamed } from "./payout-times";
import { claim, loadPayouts, payoutsOf } from "./payouts";
import { approved, signed } from "./payouts-kit";

const NOW = 1_800_000_000;
const EXPIRES = NOW + 86_400;

/** The node's list with one payout, signed against checkpoint 64, and the times it names, `undefined` for a node that predates them. */
const listed = (withdrawal: SignedWithdrawal, payableFrom: number | null | undefined, uncappedFrom: number | null | undefined = null): PayoutsPage => ({
  seq: 100, loaded: true, next: null,
  payouts: [{ nonce: withdrawal.nonce, amount: "10", withdrawal, ...(payableFrom === undefined ? {} : { payable_from: payableFrom }), ...(uncappedFrom === undefined ? {} : { uncapped_from: uncappedFrom }) }],
});

/** A wallet whose claim the vault refuses with custom error `signature` naming checkpoint 64 and the time `at`, on its send or, `method`, on the call before it. */
const refusing = (signature: string, at: number, method = "eth_sendTransaction") => ({
  fail: { [method]: { code: 3, message: `execution reverted: custom error ${toFunctionSelector(`function ${signature}`)}${encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }], [64n, BigInt(at)]).slice(2)}` } },
});

const status = (store: Awaited<ReturnType<typeof connected>>["store"]) => payoutsOf(store.getSnapshot())[0]?.status;

describe("a withdrawal inside its snapshot's review period", () => {
  it("names when the vault pays it, offers no claim until then, and offers one once the node's clock passes it", async () => {
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW + 600, NOW + 86_400);
    await loadPayouts(store);
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: NOW + 600, expiresAt: EXPIRES });
    store.patch({ now: (NOW + 599) * 1000 });
    expect(status(store)?.kind).toBe("pending");
    store.patch({ now: (NOW + 600) * 1000 });
    expect(status(store)?.kind).toBe("claimable");
  });

  it("waits, and reads again, while the node has not yet read the period's end", async () => {
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), null);
    await loadPayouts(store);
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: null, expiresAt: EXPIRES });
    expect(awaitsPayableTime(payoutsOf(store.getSnapshot()))).toBe(true);
  });

  it("waits for the node's time for a later authorization proving against another snapshot, and offers a node's that names none", async () => {
    const base = signed(4, EXPIRES + 60);
    if (base.authorization === undefined) throw new Error("the kit's withdrawal has no authorization");
    const later: SignedWithdrawal = { ...base, authorization: { ...base.authorization, checkpoint_seq: 65 } };
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW + 600);
    await loadPayouts(store);
    store.patch({ authorizations: [later] });
    expect(status(store)).toMatchObject({ kind: "pending", reason: "review", from: null });
    const old = await connected();
    old.store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    old.client.payoutsPage = listed(signed(4, EXPIRES), undefined, undefined);
    await loadPayouts(old.store);
    expect(status(old.store)?.kind).toBe("claimable");
  });

  it("takes the time from the vault's refusal of a claim sent early", async () => {
    const { client, provider, store } = await connected(refusing("ChallengeWindowOpen(uint64,uint256)", NOW + 300));
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW - 1);
    await loadPayouts(store);
    await claim(store, 4);
    expect(provider.sent).toHaveLength(1);
    expect(store.getSnapshot().notices.payouts?.text).toContain("because the review period of the snapshot that approved this withdrawal has not yet ended");
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: NOW + 300, expiresAt: EXPIRES });
  });
});

describe("a signed withdrawal the node's list has not timed", () => {
  it("waits for the list before it is offered, and is offered from a node whose list names no times or has no list", async () => {
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)], authorizations: [signed(4, EXPIRES)] });
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: null, expiresAt: EXPIRES });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW - 1);
    await loadPayouts(store);
    expect(status(store)?.kind).toBe("claimable");
    const none = await connected();
    none.store.patch({ now: NOW * 1000, approvals: [approved(4, 80)], authorizations: [signed(4, EXPIRES)] });
    none.client.payoutsPage = listed(signed(4, EXPIRES), undefined, undefined);
    await loadPayouts(none.store);
    expect(status(none.store)?.kind).toBe("claimable");
  });

  it("keeps what it knew of the node from a list with nothing in it", () => {
    expect(timesNamed([], null)).toBeNull();
    expect(timesNamed([], true)).toBe(true);
  });
});

describe("a claim the chain says the vault refuses", () => {
  it("is refused before the wallet sends it, with the time the refusal names", async () => {
    const { client, provider, store } = await connected(refusing("ChallengeWindowOpen(uint64,uint256)", NOW + 300, "eth_call"));
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW - 1);
    await loadPayouts(store);
    await claim(store, 4);
    expect(provider.sent).toHaveLength(0);
    expect(store.getSnapshot().notices.payouts?.text).toContain(`It can be claimed from ${formatStamp((NOW + 300) * 1000)} UTC.`);
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: NOW + 300, expiresAt: EXPIRES });
  });
});

describe("payment times across a move to another server", () => {
  it("keep the carried times under the next list's, and a daily-limit refusal for the same snapshot", () => {
    const carried = { 4: { checkpointSeq: 64, payableFrom: NOW, uncappedFrom: NOW + 80_000, capped: true as const }, 5: { checkpointSeq: 64, payableFrom: NOW, uncappedFrom: null } };
    const listedNow = { 4: { checkpointSeq: 64, payableFrom: NOW, uncappedFrom: NOW + 80_000 }, 6: { checkpointSeq: 70, payableFrom: NOW + 60, uncappedFrom: null } };
    expect(mergeTimes(carried, listedNow)).toEqual({ 4: carried[4], 5: carried[5], 6: listedNow[6] });
    expect(mergeTimes(carried, { 4: { checkpointSeq: 70, payableFrom: NOW + 60, uncappedFrom: null } })[4]).toEqual({ checkpointSeq: 70, payableFrom: NOW + 60, uncappedFrom: null });
  });
});

describe("a withdrawal past the vault's daily limit", () => {
  it("waits until its snapshot is a day old once the vault refuses it for the limit, keeps that across a read, and is offered again then", async () => {
    const { client, store } = await connected(refusing("YoungCheckpointCapReached(uint64,uint256)", NOW + 80_000));
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW - 60, NOW + 80_000);
    await loadPayouts(store);
    expect(status(store)?.kind).toBe("claimable");
    await claim(store, 4);
    expect(store.getSnapshot().notices.payouts?.text).toContain("daily limit on payments against snapshots less than a day old");
    expect(status(store)).toEqual({ kind: "pending", reason: "limit", from: NOW + 80_000, expiresAt: EXPIRES });
    await loadPayouts(store);
    expect(status(store)?.kind).toBe("pending");
    store.patch({ now: (NOW + 80_000) * 1000 });
    expect(status(store)?.kind).toBe("claimable");
  });

  it("says the approval must be renewed when the wait outlasts it", () => {
    expect(pendingWords({ kind: "pending", reason: "limit", from: EXPIRES + 10, expiresAt: EXPIRES })).toContain("select Renew the claim then");
    expect(pendingWords({ kind: "pending", reason: "limit", from: EXPIRES - 10, expiresAt: EXPIRES })).not.toContain("Renew");
  });
});

describe("a withdrawal payable now", () => {
  it("is offered once its review period has passed, though its snapshot counts against the limit until it is a day old", async () => {
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW - 60, NOW + 80_000);
    await loadPayouts(store);
    expect(status(store)).toMatchObject({ kind: "claimable", expiresAt: EXPIRES });
  });
});
