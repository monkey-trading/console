/** A USDC distribution claim the vault refuses for its daily limit keeps its proof and waits for it to pay (monkey-trading/console#637). */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Refusal } from "../engine/claim-refusal";
import { SIM_EPOCH_MS } from "../mock";
import { EPOCH_MS } from "../mock/monkey-state";
import { dailyLimit } from "../store/emissions";
import { claimDistribution } from "./actions";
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
    expect(store.getSnapshot().distributionHeld).toEqual({ proof: refused, from });

    expect(await claimDistribution(panel)).toBe(false);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().notices.distribution).toMatchObject({ tone: "info", text: dailyLimit(from) });

    store.patch({ now: from * 1000 });
    expect(await claimDistribution(panel)).toBe(true);
    expect(claims).toHaveBeenCalledTimes(2);
    expect(claims.mock.calls[1]?.[0]).toBe(refused);
    expect(store.getSnapshot().distributionHeld).toBeNull();
    stop();
  });

  it("keeps nothing for a refusal that names no time, nor for one that is not the daily limit", async () => {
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
    expect(store.getSnapshot().distributionHeld).toBeNull();
    stop();
  });
});
