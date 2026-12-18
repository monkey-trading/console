/** Tests for when the vault pays a signed withdrawal (monkey-trading/console#637): inside its snapshot's review period, past the vault's daily limit, and payable now. */

import { encodeAbiParameters, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";

import type { PayoutsPage, SignedWithdrawal } from "../engine/types";
import { connected } from "./live-kit";
import { pendingWords } from "./payout-words";
import { awaitsPayableTime } from "./payout-times";
import { claim, loadPayouts, payoutsOf } from "./payouts";
import { approved, signed } from "./payouts-kit";

const NOW = 1_800_000_000;
const EXPIRES = NOW + 86_400;

/** The node's list with one payout, signed against checkpoint 64, and the times it names, `undefined` for a node that predates them. */
const listed = (withdrawal: SignedWithdrawal, payableFrom: number | null | undefined, uncappedFrom: number | null | undefined = null): PayoutsPage => ({
  seq: 100, loaded: true, next: null,
  payouts: [{ nonce: withdrawal.nonce, amount: "10", withdrawal, ...(payableFrom === undefined ? {} : { payable_from: payableFrom }), ...(uncappedFrom === undefined ? {} : { uncapped_from: uncappedFrom }) }],
});

/** A wallet whose claim the vault refuses with custom error `signature` naming checkpoint 64 and the time `at`. */
const refusing = (signature: string, at: number) => ({
  fail: { eth_sendTransaction: { code: 3, message: `execution reverted: custom error ${toFunctionSelector(`function ${signature}`)}${encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }], [64n, BigInt(at)]).slice(2)}` } },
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

  it("reads no time for a later authorization proving against another snapshot, nor from a node that names none", async () => {
    const base = signed(4, EXPIRES + 60);
    if (base.authorization === undefined) throw new Error("the kit's withdrawal has no authorization");
    const later: SignedWithdrawal = { ...base, authorization: { ...base.authorization, checkpoint_seq: 65 } };
    const { client, store } = await connected();
    store.patch({ now: NOW * 1000, approvals: [approved(4, 80)] });
    client.payoutsPage = listed(signed(4, EXPIRES), NOW + 600);
    await loadPayouts(store);
    store.patch({ authorizations: [later] });
    expect(status(store)?.kind).toBe("claimable");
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
    expect(store.getSnapshot().notices.payouts?.text).toContain("still within its review period");
    expect(status(store)).toEqual({ kind: "pending", reason: "review", from: NOW + 300, expiresAt: EXPIRES });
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
    expect(pendingWords("limit", EXPIRES + 10, EXPIRES)).toContain("select Renew the claim then");
    expect(pendingWords("limit", EXPIRES - 10, EXPIRES)).not.toContain("Renew");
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
