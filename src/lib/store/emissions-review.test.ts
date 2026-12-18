/** The MONKEY claim waits for the vault's review period of its proof's snapshot, holding an earlier proof that pays sooner (monkey-trading/console#637). */

import { decodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";

import { Refusal } from "../engine/claim-refusal";
import type { EntitlementProof } from "../engine/emissions";
import { ACCOUNT } from "../engine/wallet-kit";
import { MONKEY_UNIT } from "../format";
import { formatStamp } from "../time";
import { claimEmissions, emissionsPosition, entitlementLanded, inReview, releaseRefused, reviewLine } from "./emissions";
import { connected } from "./live-kit";

const MINTER_ABI = parseAbi(["function claimEmissions(address account, uint256 entitled, uint64 checkpointSeq, bytes32[] siblings) returns (uint256)"]);
const NOW = 1_800_000_000;
const accepted = (payableFrom: number | null | undefined, seq = 40, entitled = 5n): EntitlementProof => ({
  seq, root: `0x${"11".repeat(32)}`, account: ACCOUNT, entitled: (entitled * MONKEY_UNIT).toString(), siblings: [], accepted_seq: seq, newest_seq: seq, claimable: true,
  ...(payableFrom === undefined ? {} : { payable_from: payableFrom }),
});
const vault = { claimed: 2n * MONKEY_UNIT, latestSeq: 40 };

describe("the MONKEY claim and the vault's review period", () => {
  it("offers nothing until the period has passed on the node's clock, then the whole due amount", () => {
    expect(emissionsPosition(accepted(NOW + 600), vault, NOW)).toMatchObject({ checkpoint: "review", claimable: 0n, review: [{ amount: 3n * MONKEY_UNIT, from: NOW + 600 }] });
    expect(emissionsPosition(accepted(NOW + 600), vault, NOW + 600)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT, review: [] });
  });

  it("reads no period from a node that names none, and waits with no time while the node cannot read it", () => {
    expect(emissionsPosition(accepted(undefined), vault, NOW)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT });
    expect(emissionsPosition(accepted(null), vault, NOW)).toMatchObject({ checkpoint: "review", claimable: 0n, review: [{ amount: 3n * MONKEY_UNIT, from: null }] });
    expect(reviewLine("3 MONKEY", null)).toBe("3 MONKEY of this amount can be claimed once the review period of the snapshot that records it has ended. The time will appear here shortly.");
    expect(reviewLine("3 MONKEY", NOW)).toBe(`3 MONKEY of this amount can be claimed from ${formatStamp(NOW * 1000)} UTC, when the review period of the snapshot that records it ends.`);
  });

  it("says no time is due for what has all been claimed", () => {
    expect(emissionsPosition(accepted(NOW + 600), { ...vault, claimed: 5n * MONKEY_UNIT }, NOW)).toMatchObject({ claimable: 0n, review: [] });
  });

  it("sends no claim inside the period and says from when it can be claimed", async () => {
    const { client, provider, store } = await connected({ emissionsClaimed: 2n * MONKEY_UNIT, latestSeq: 40 });
    client.entitlement = accepted(NOW + 600);
    store.patch({ now: NOW * 1000 });
    await claimEmissions(store);
    expect(provider.sent).toHaveLength(0);
    expect(store.getSnapshot().notices.emissions).toMatchObject({ tone: "info", text: inReview(NOW + 600) });
    store.patch({ now: (NOW + 600) * 1000 });
    await claimEmissions(store);
    expect(provider.sent).toHaveLength(1);
  });
});

describe("a MONKEY proof held from an earlier snapshot", () => {
  // The node moved on to a younger snapshot before the first one's review period passed, as it does while snapshots post more often.
  const earlier = accepted(NOW - 60, 40, 5n);
  const latest = accepted(NOW + 3_000, 44, 8n);

  it("is offered once its period has passed, with the latest proof's further amount at its own time", () => {
    expect(emissionsPosition(latest, vault, NOW, earlier)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT, review: [{ amount: 3n * MONKEY_UNIT, from: NOW + 3_000 }], awaiting: 0n });
    expect(emissionsPosition(latest, vault, NOW + 3_000, earlier)).toMatchObject({ checkpoint: "posted", claimable: 6n * MONKEY_UNIT, review: [] });
  });

  it("says when each part pays while both periods run", () => {
    const young = accepted(NOW + 60, 40, 5n);
    expect(emissionsPosition(latest, vault, NOW, young)).toMatchObject({ checkpoint: "review", claimable: 0n, review: [{ amount: 3n * MONKEY_UNIT, from: NOW + 60 }, { amount: 3n * MONKEY_UNIT, from: NOW + 3_000 }] });
  });

  it("is kept as the node's answers move on, and given up once the vault has paid it", async () => {
    const { store } = await connected();
    store.patch({ emissionsVault: vault });
    store.patch(entitlementLanded(store.getSnapshot(), earlier));
    store.patch(entitlementLanded(store.getSnapshot(), latest));
    expect(store.getSnapshot().claimHolds.emissions).toBe(earlier);
    expect(store.getSnapshot().entitlement?.seq).toBe(44);
    // An answer at a snapshot the vault has not accepted, as while a node starts, keeps it.
    store.patch(entitlementLanded(store.getSnapshot(), { ...accepted(null, 46, 9n), claimable: false }));
    expect(store.getSnapshot().claimHolds.emissions).toBe(earlier);
    store.patch({ emissionsVault: { claimed: 5n * MONKEY_UNIT, latestSeq: 44 } });
    store.patch(entitlementLanded(store.getSnapshot(), latest));
    expect(store.getSnapshot().claimHolds.emissions).toBe(latest);
  });

  it("is what the claim sends while the node's latest is under review", async () => {
    const { client, provider, store } = await connected({ emissionsClaimed: 2n * MONKEY_UNIT, latestSeq: 44 });
    store.patch({ now: NOW * 1000, emissionsVault: vault });
    store.patch(entitlementLanded(store.getSnapshot(), earlier));
    client.entitlement = latest;
    await claimEmissions(store);
    expect(provider.sent).toHaveLength(1);
    const call = decodeFunctionData({ abi: MINTER_ABI, data: provider.sent[0]?.data ?? "0x" });
    expect(call.args?.[2]).toBe(40n);
    expect(call.args?.[1]).toBe(5n * MONKEY_UNIT);
  });

  it("is dropped when the vault refuses a claim for a reason that waiting does not end, and kept for one that names a time or a failure that is no refusal", async () => {
    const { store, wallet } = await connected();
    store.patch(entitlementLanded(store.getSnapshot(), earlier));
    releaseRefused(store, wallet, "emissions", new Refusal("window", "ChallengeWindowOpen", NOW, { cause: null }));
    releaseRefused(store, wallet, "emissions", new Refusal("limit", "YoungCheckpointCapReached", null, { cause: null }));
    releaseRefused(store, wallet, "emissions", new Error("The request timed out."));
    expect(store.getSnapshot().claimHolds.emissions).toBe(earlier);
    releaseRefused(store, wallet, "emissions", new Refusal("key", "InvalidSignerEpoch", undefined, { cause: null }));
    expect(store.getSnapshot().claimHolds.emissions).toBeNull();
  });
});
