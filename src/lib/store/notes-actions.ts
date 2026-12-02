/** Subscribing to the senior notes and redeeming them: each signed by the owner's wallet for the account in use, as a withdrawal is, since a session key moves no funds. */

import { enclaveOf } from "../engine/attestation";
import { redeemNotesTypedData, subscribeNotesTypedData } from "../engine/eip712";
import type { ActionResult } from "../engine/client";
import type { EngineEvent } from "../engine/types";
import { fixedToWire, type Fixed } from "../fixed";
import { describeNotesReject } from "../messages";
import { actingAddress } from "../sub-accounts";
import { notesKey } from "./notes-feed";
import { domainOf, signed } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/**
 * Puts a refusal on `surface`, as the account that sent the request, and starts reading the account and the notes again; true when the request was not refused.
 * The read is not waited for: it can be asked to run again by every tick while it runs, so waiting could hold the form for as long as ticks keep coming.
 * A connection that changed to another account while the request was out says nothing of its answer: that account's own reads come in their place.
 */
function settle(store: ConsoleStore, surface: NoticeSurface, sender: string | undefined, result: ActionResult): boolean {
  if (actingAddress(store.getSnapshot()) !== sender) return false;
  const refused = result.events.find((event): event is Extract<EngineEvent, { type: "notes_rejected" }> => event.type === "notes_rejected");
  if (refused !== undefined) store.notify(surface, describeNotesReject(refused.reason));
  void store.refresh(true);
  store.houseStats.refresh(notesKey(enclaveOf(store.getSnapshot().attestation)));
  return refused === undefined;
}

/** Moves `amount` of the account's withdrawable cash into senior notes at par; true when the server took the request, false when it refused it or it did not go. */
export async function subscribeNotes(store: ConsoleStore, amount: Fixed): Promise<boolean> {
  const wire = fixedToWire(amount);
  const sender = actingAddress(store.getSnapshot()) ?? undefined;
  const out = await signed(store, "notesSubscribe", `subscribe ${wire} USDC to senior notes`, (t, account) => subscribeNotesTypedData(domainOf(store), account, wire, t), (auth, _wallet, account) =>
    store.deps.client.notes.subscribe({ account, amount: wire, auth }), "report", sender, true,
  );
  return out.ok && settle(store, "notesSubscribe", sender, out.result);
}

/** Queues a redemption of `amount` of the claim, or of the whole claim, which also takes the coupon accrued while it waits; true when the server took the request. */
export async function redeemNotes(store: ConsoleStore, amount: Fixed, whole: boolean): Promise<boolean> {
  const wire = fixedToWire(amount);
  const sender = actingAddress(store.getSnapshot()) ?? undefined;
  const out = await signed(store, "notesRedeem", whole ? "redeem all of your senior notes" : `redeem ${wire} USDC of senior notes`, (t, account) => redeemNotesTypedData(domainOf(store), account, wire, whole, t), (auth, _wallet, account) =>
    store.deps.client.notes.redeem({ account, amount: wire, whole, auth }), "report", sender, true,
  );
  return out.ok && settle(store, "notesRedeem", sender, out.result);
}
