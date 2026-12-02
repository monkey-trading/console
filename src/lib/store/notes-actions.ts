/** Subscribing to the senior notes and redeeming them: each signed by the account's own wallet, as a withdrawal is, since a session key moves no funds. */

import { enclaveOf } from "../engine/attestation";
import { redeemNotesTypedData, subscribeNotesTypedData } from "../engine/eip712";
import type { ActionResult } from "../engine/client";
import type { EngineEvent } from "../engine/types";
import { fixedToWire, type Fixed } from "../fixed";
import { describeReject } from "../messages";
import { describeSubscriptionFunds } from "../notes-words";
import { notesKey } from "./notes-feed";
import { domainOf, signed } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/** Puts a refusal on `surface` and reads the account and the notes again; true when the request was not refused. */
async function settle(store: ConsoleStore, surface: NoticeSurface, result: ActionResult): Promise<boolean> {
  const refused = result.events.find((event): event is Extract<EngineEvent, { type: "notes_rejected" }> => event.type === "notes_rejected");
  if (refused !== undefined) store.notify(surface, refused.reason.kind === "insufficient_funds" ? describeSubscriptionFunds(refused.reason.available) : describeReject(refused.reason));
  await store.refresh(true);
  store.houseStats.refresh(notesKey(enclaveOf(store.getSnapshot().attestation)));
  return refused === undefined;
}

/** Moves `amount` of the account's withdrawable cash into senior notes at par; true when the server took the request, false when it refused it or it did not go. */
export async function subscribeNotes(store: ConsoleStore, amount: Fixed): Promise<boolean> {
  const wire = fixedToWire(amount);
  const out = await signed(store, "notesSubscribe", `subscribe ${wire} USDC to senior notes`, (t, account) => subscribeNotesTypedData(domainOf(store), account, wire, t), (auth, wallet) =>
    store.deps.client.notes.subscribe({ account: wallet.address, amount: wire, auth }), "report",
  );
  return out.ok && (await settle(store, "notesSubscribe", out.result));
}

/** Queues a redemption of `amount` of the claim, or of the whole claim, which also takes the coupon accrued while it waits; true when the server took the request. */
export async function redeemNotes(store: ConsoleStore, amount: Fixed, whole: boolean): Promise<boolean> {
  const wire = fixedToWire(amount);
  const out = await signed(store, "notesRedeem", whole ? "redeem all of your senior notes" : `redeem ${wire} USDC of senior notes`, (t, account) => redeemNotesTypedData(domainOf(store), account, wire, whole, t), (auth, wallet) =>
    store.deps.client.notes.redeem({ account: wallet.address, amount: wire, whole, auth }), "report",
  );
  return out.ok && (await settle(store, "notesRedeem", out.result));
}
