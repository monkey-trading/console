/** The MONKEY claim waits for the vault's review period of its proof's snapshot (monkey-trading/console#637). */

import { describe, expect, it } from "vitest";

import type { EntitlementProof } from "../engine/emissions";
import { ACCOUNT } from "../engine/wallet-kit";
import { MONKEY_UNIT } from "../format";
import { claimEmissions, emissionsPosition, inReview } from "./emissions";
import { connected } from "./live-kit";

const NOW = 1_800_000_000;
const accepted = (payableFrom: number | null | undefined): EntitlementProof => ({
  seq: 40, root: `0x${"11".repeat(32)}`, account: ACCOUNT, entitled: (5n * MONKEY_UNIT).toString(), siblings: [], accepted_seq: 40, newest_seq: 40, claimable: true,
  ...(payableFrom === undefined ? {} : { payable_from: payableFrom }),
});
const vault = { claimed: 2n * MONKEY_UNIT, latestSeq: 40 };

describe("the MONKEY claim and the vault's review period", () => {
  it("offers nothing until the period has passed on the node's clock, then the whole due amount", () => {
    expect(emissionsPosition(accepted(NOW + 600), vault, NOW)).toMatchObject({ checkpoint: "review", claimable: 0n });
    expect(emissionsPosition(accepted(NOW + 600), vault, NOW + 600)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT });
  });

  it("reads no period from a node that names none, or none for the proof", () => {
    expect(emissionsPosition(accepted(undefined), vault, NOW)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT });
    expect(emissionsPosition(accepted(null), vault, NOW)).toMatchObject({ checkpoint: "posted", claimable: 3n * MONKEY_UNIT });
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
