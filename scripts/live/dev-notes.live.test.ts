/**
 * The senior notes dev scenario: the console's store and actions against a real dev node whose genesis opens the notes
 * (`TRADING_SCENARIO=notes scripts/dev-trading.sh`). A funded wallet reads the notes' terms through the signed client,
 * is refused by the server, with its own reasons worded at the subscription's control, for a subscription under 10 USDC and one past its cash, subscribes
 * and holds the notes at par in the account read, queues a redemption that the queue lists with its due time after the notice
 * in force, and is refused a second redemption and a subscription while it waits.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeAccount } from "../../src/lib/models";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import type { NotesView } from "../../src/lib/engine/notes-types";
import { fixedFromInt, fixedFromWire, parseFixed } from "../../src/lib/fixed";
import { ownRedemption, standingOf } from "../../src/lib/notes-view";
import { attestEligibility } from "../../src/lib/store/actions";
import { redeemNotes, subscribeNotes } from "../../src/lib/store/notes-actions";
import { curl, startRig, until, type Rig } from "./trading-kit";

const FUND = "10000";
/** The notice in force, as `scripts/dev-trading.sh` writes it into the node's genesis. */
const NOTICE_MS = 2_419_200_000;

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const notes = (): Promise<NotesView> => rig.store.deps.client.notes.view();
/** The holding as the account read gives it, verified by the client, decoded as every screen decodes it. */
const holding = async () => decodeAccount(await rig.store.deps.client.account(ACCOUNT)).notes;

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("the senior notes on a node that opens them", () => {
  it("funds the account and reads the terms the genesis names, open with capacity left and no holder", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: FUND });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().eligibility === "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed(FUND));
    const view = await notes();
    expect(view.terms).toEqual({ coupon_bps: 500, tier_boosts_bps: [0, 500, 1_000], coverage_bps: 30_000, redemption_notice_ms: NOTICE_MS, cut_notice_ms: 3_024_000_000 });
    expect(standingOf(view)).toBe("open");
    expect(view).toMatchObject({ claims: "0", value: "1", holders: 0, queued: 0, queue: [] });
    expect(fixedFromWire(view.available)).toBeGreaterThan(fixedFromInt(1_000_000));
    expect(await holding()).toBeUndefined();
  });

  it("shows the server's refusal of a subscription under 10 USDC and of one past the cash at the subscription's control, in plain words", async () => {
    expect(await subscribeNotes(rig.store, fixedFromInt(9))).toBe(false);
    expect(snapshot().notices.notesSubscribe?.text).toBe("The minimum subscription is 10 USDC.");
    expect(await subscribeNotes(rig.store, fixedFromInt(20_000))).toBe(false);
    expect(snapshot().notices.notesSubscribe?.text).toBe("Insufficient funds. You can subscribe at most $10,000.00 at the moment, which is the cash you could withdraw.");
    expect(snapshot().notices.notesRedeem).toBeUndefined();
  });

  it("subscribes at par: the cash leaves the balance, the holding is a claim worth its full value, and the notes count it", async () => {
    expect(await subscribeNotes(rig.store, fixedFromInt(400))).toBe(true);
    expect(snapshot().notices.notesSubscribe).toBeUndefined();
    await wait(() => snapshot().account?.notes !== undefined, 30_000, "the holding in the account read");
    const held = await holding();
    expect(held).toMatchObject({ claim: fixedFromInt(400), value: fixedFromInt(400), redeeming: 0n });
    expect(snapshot().account?.balance).toBe(fixedFromInt(9_600));
    const view = await notes();
    expect(view).toMatchObject({ claims: "400", value: "1", notes_value: "400", holders: 1, queued: 0 });
  });

  it("queues a part of the claim, lists it with its due time after the notice, and refuses a second redemption and a subscription while it waits", async () => {
    const before = Date.now();
    expect(await redeemNotes(rig.store, fixedFromInt(100), false)).toBe(true);
    await wait(() => (snapshot().account?.notes?.redeeming ?? 0n) === fixedFromInt(100), 30_000, "the redemption in the account read");
    const view = await notes();
    const mine = ownRedemption(view, ACCOUNT);
    expect(mine).toMatchObject({ ticket: 0, amount: "100", whole: false });
    // Due the notice after the node's own clock, which the test's clock follows closely.
    expect(Math.abs((mine?.due ?? 0) - (before + NOTICE_MS))).toBeLessThan(60_000);
    expect(view.queued).toBe(1);
    expect(await redeemNotes(rig.store, fixedFromInt(50), false)).toBe(false);
    expect(snapshot().notices.notesRedeem?.text).toBe("A redemption of your notes is already waiting to be paid. You can request another once it has been paid.");
    expect(await subscribeNotes(rig.store, fixedFromInt(50))).toBe(false);
    expect(snapshot().notices.notesSubscribe?.text).toBe("This subscription was not accepted. A redemption of your notes is waiting to be paid, and you can subscribe again once it has been paid.");
    // The requests above accrued the holding's coupon up to their time, a few seconds of 5% a year.
    const claim = (await holding())?.claim ?? 0n;
    expect(claim).toBeGreaterThanOrEqual(fixedFromInt(400));
    expect(claim).toBeLessThan(fixedFromInt(400) + 1_000_000n);
  });
});
