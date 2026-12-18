/**
 * A USDC distribution claim the vault refuses for its daily limit keeps its proof and waits for it to pay, and one sends the proof held from an
 * earlier snapshot while the node's latest is under review (monkey-trading/console#637).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Refusal } from "../engine/claim-refusal";
import { SIM_EPOCH_MS } from "../mock";
import { EPOCH_MS } from "../mock/monkey-state";
import { dailyLimit } from "../store/emissions";
import { claimDistribution, distributionPosition } from "./actions";
import { setup } from "./panel-kit";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a distribution claim past the vault's daily limit", () => {
  it("keeps the refused proof, sends nothing until its snapshot is a day old, then claims with that proof", async () => {
    const { node, store, panel, stop } = await setup();
    node.client.tick(SIM_EPOCH_MS + EPOCH_MS);
    await panel.refreshWallet();
    const staking = store.liveWallet?.staking;
    if (staking === undefined) throw new Error("the kit's wallet has no staking");
    const from = Math.floor(store.getSnapshot().now / 1000) + 3_600;
    const claims = vi.spyOn(staking, "claimDistribution").mockImplementationOnce(() => Promise.reject(new Refusal("Your claim was not sent, because the vault has reached its daily limit.", "YoungCheckpointCapReached", from, { cause: null })));
    expect(await claimDistribution(panel)).toBe(false);
    const refused = claims.mock.calls[0]?.[0];
    if (refused === undefined) throw new Error("no claim was sent");
    expect(store.getSnapshot().claimHolds).toMatchObject({ distribution: refused, limit: { seq: refused.seq, until: from } });
    const { proof, position } = panel.getSnapshot().wallet;
    const now = Math.floor(store.getSnapshot().now / 1000);
    expect(distributionPosition(proof.value, position.value, now, store.getSnapshot().claimHolds)).toMatchObject({ claimable: 0n, limitedUntil: from });

    expect(await claimDistribution(panel)).toBe(false);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().notices.distribution).toMatchObject({ tone: "info", text: dailyLimit(from) });

    store.patch({ now: from * 1000 });
    expect(await claimDistribution(panel)).toBe(true);
    expect(claims).toHaveBeenCalledTimes(2);
    expect(claims.mock.calls[1]?.[0]).toMatchObject({ seq: refused.seq, entitled: refused.entitled });
    stop();
  });

  it("keeps no limit for a refusal that names no time, nor for one that is not the daily limit", async () => {
    const { node, store, panel, stop } = await setup();
    node.client.tick(SIM_EPOCH_MS + EPOCH_MS);
    await panel.refreshWallet();
    const staking = store.liveWallet?.staking;
    if (staking === undefined) throw new Error("the kit's wallet has no staking");
    vi.spyOn(staking, "claimDistribution")
      .mockImplementationOnce(() => Promise.reject(new Refusal("limit", "YoungCheckpointCapReached", null, { cause: null })))
      .mockImplementationOnce(() => Promise.reject(new Refusal("window", "ChallengeWindowOpen", 1, { cause: null })));
    expect(await claimDistribution(panel)).toBe(false);
    expect(await claimDistribution(panel)).toBe(false);
    expect(store.getSnapshot().claimHolds.limit).toBeNull();
    // Waiting ends both, so the proof stays held.
    expect(store.getSnapshot().claimHolds.distribution).not.toBeNull();
    stop();
  });

  it("drops the held proof when the vault refuses a claim for a reason waiting does not end", async () => {
    const { node, store, panel, stop } = await setup();
    node.client.tick(SIM_EPOCH_MS + EPOCH_MS);
    await panel.refreshWallet();
    const staking = store.liveWallet?.staking;
    if (staking === undefined) throw new Error("the kit's wallet has no staking");
    vi.spyOn(staking, "claimDistribution").mockImplementationOnce(() => Promise.reject(new Refusal("key", "InvalidSignerEpoch", undefined, { cause: null })));
    expect(store.getSnapshot().claimHolds.distribution).not.toBeNull();
    // The node's next answer is held again once the page reads it after the claim.
    const patches = vi.spyOn(store, "patch");
    expect(await claimDistribution(panel)).toBe(false);
    expect(patches.mock.calls.some(([change]) => change.claimHolds?.distribution === null && change.claimHolds.limit === null)).toBe(true);
    stop();
  });
});

describe("a distribution proof held from an earlier snapshot", () => {
  it("is sent once the daily limit that named it has passed, though the node's latest proof is payable", async () => {
    const { node, store, panel, stop } = await setup();
    node.client.tick(SIM_EPOCH_MS + EPOCH_MS);
    await panel.refreshWallet();
    const staking = store.liveWallet?.staking;
    if (staking === undefined) throw new Error("the kit's wallet has no staking");
    const current = await node.client.stats.distributions(store.liveWallet?.address ?? "");
    if (current === null) throw new Error("the kit's account has no distribution");
    const now = Math.floor(store.getSnapshot().now / 1000);
    // A younger proof still counts against the limit; the vault pays the one it named once that is a day old.
    const younger = { ...current, seq: current.seq + 4, accepted_seq: current.seq + 4, entitled: (BigInt(current.entitled) + 1_000n).toString(), payable_from: now - 10 };
    node.client.stats.distributions = async () => younger;
    store.patch({ claimHolds: { emissions: null, distribution: current, limit: { seq: current.seq, until: now - 1 } } });
    const { position } = panel.getSnapshot().wallet;
    expect(distributionPosition(younger, position.value, now, store.getSnapshot().claimHolds)).toMatchObject({ claimable: BigInt(current.entitled) - (position.value?.distributionsClaimed ?? 0n), limitedUntil: null });
    const claims = vi.spyOn(staking, "claimDistribution").mockImplementationOnce(async () => "0xhash");
    expect(await claimDistribution(panel)).toBe(true);
    expect(claims.mock.calls[0]?.[0]).toBe(current);
    stop();
  });

  it("is what the claim sends while the node's latest proof is under review", async () => {
    const { node, store, panel, stop } = await setup();
    node.client.tick(SIM_EPOCH_MS + EPOCH_MS);
    await panel.refreshWallet();
    const staking = store.liveWallet?.staking;
    if (staking === undefined) throw new Error("the kit's wallet has no staking");
    const current = await node.client.stats.distributions(store.liveWallet?.address ?? "");
    if (current === null) throw new Error("the kit's account has no distribution");
    const now = Math.floor(store.getSnapshot().now / 1000);
    // The node has moved on to a younger snapshot, whose review period runs for an hour yet.
    node.client.stats.distributions = async () => ({ ...current, seq: current.seq + 4, accepted_seq: current.seq + 4, payable_from: now + 3_600 });
    const held = { ...current, payable_from: now - 60 };
    store.patch({ claimHolds: { emissions: null, distribution: held, limit: null } });
    const claims = vi.spyOn(staking, "claimDistribution").mockImplementationOnce(async () => "0xhash");
    expect(await claimDistribution(panel)).toBe(true);
    expect(claims.mock.calls[0]?.[0]).toBe(held);
    stop();
  });
});
