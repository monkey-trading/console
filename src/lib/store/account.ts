/** The connected account's reads: eligibility, its withdrawal queue and history, and its state. */

import { carryAccrued } from "../engine/claim-standing";
import { EngineError } from "../engine/client";
import { UntrustedError } from "../engine/trust-errors";
import { asSentence } from "../format";
import { decodeAccount } from "../models";
import { actingAddress } from "../sub-accounts";
import { applyActing, commitSettled, ownedFrom, settleActing } from "./acting";
import { emptyHistoryKey, NOT_CREDITED_MS, uncreditedKey, UNTIL_EVENT } from "./quiet-reads";
import { decideSetup } from "./setup";
import type { ConsoleStore } from "./store";

/** What `read` answers, or null for a 404: an account the node does not hold yet is an empty one. */
async function readOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof EngineError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Reads the connected account's state into the store; a never-credited account is an empty one.
 * The wallet may change while the reads run; an answer for another account is dropped. A failure
 * is put on the `accountRead` surface and never thrown: it says nothing about the markets and house figures
 * the same refresh read, so it must not reach that read's error handling.
 * A node across the network answers 404 for the account and its entitlement until the account is
 * credited: the account, its entitlement, eligibility and withdrawal queue are then read again at most
 * every `NOT_CREDITED_MS`, and at once on an event for the account (`QuietReads`); an eligibility
 * change reaches the console as the `eligibility_attested` event for the account, which is one. The
 * history of an account that has none is not read again until an event for the account. A credited
 * account's reads other than that empty history are never held back.
 */
export async function loadAccount(store: ConsoleStore, withHistory: boolean): Promise<void> {
  const wallet = store.getSnapshot().wallet;
  if (!wallet) return;
  const { client } = store.deps;
  const quiet = client.signatures === "none" ? null : store.quiet; // the mock runs in this page: nothing to spare
  const mark = store.quiet.mark();
  const keyAtRead = store.sessionKey;
  const acting = actingAddress(store.getSnapshot()) ?? wallet.address;
  // The account the reads in flight are for: an answer or a failure for another is dropped.
  let target = acting;
  const key = uncreditedKey(acting);
  const emptyHistory = emptyHistoryKey(acting);
  try {
    // A read asked for with history follows an event, an action or a return of the feed: it reads everything. Otherwise what is held is the last read's, and nothing in it changes without an event.
    if (!withHistory && quiet?.resting(key) === true) return;
    // Numbered as it starts: a fill answered before then is in it, which is what releases the bets page's hold on the fill.
    const serial = (store.bets.started += 1);
    const [eligibility, queue, entitlement] = await Promise.all([
      client.eligibility(wallet.address), client.withdrawalQueue(wallet.address), client.emissions(wallet.address),
    ]);
    // The wallet's own account lists its sub-accounts, so it is read whichever account the terminal acts for; the reads of the others are those of the sub-account.
    const main = await readOrNull(() => client.account(wallet.address));
    const owned = ownedFrom(main?.sub_accounts);
    const decided = settleActing(store, wallet.address, owned);
    const settled = decided.acting;
    const view = settled === null ? main : await readOrNull(() => client.account(settled));
    const mainAccount = main === null ? null : decodeAccount(main);
    const account = settled === null ? mainAccount : view === null ? null : decodeAccount(view);
    const readFor = settled ?? wallet.address;
    target = readFor;
    for (const held of account?.binaries ?? []) store.bets.held.add(held.market);
    if (account === null) quiet?.rest(uncreditedKey(readFor), NOT_CREDITED_MS, mark);
    // The wallet or the selection may have changed while the reads ran: an answer for another account is dropped.
    if (store.getSnapshot().wallet?.address !== wallet.address || actingAddress(store.getSnapshot()) !== acting) return;
    // So is one that started before the read on screen: reads outside the refresh queue (a connection, a sub-account's opening) can land out of order.
    if ((store.getSnapshot().account?.readSerial ?? 0) > serial) return;
    if (decided.deferred) {
      store.subKeys.deferred = true;
      return;
    }
    // A choice a move to another server carried is the account the outcomes it carried belong to, so they stay.
    const carried = settled !== null && store.subKeys.selection === settled;
    commitSettled(store, wallet.address, decided);
    // A selection restored from the browser changes the account as a choice does: what was read for the other is dropped first.
    if (settled !== store.getSnapshot().subAccounts.acting) applyActing(store, settled, carried);
    store.patch({ subAccounts: { acting: settled, owned, read: decided.restorable || store.getSnapshot().subAccounts.read }, eligibility: eligibility.class, queue: queue.queue, accountRead: true, mainAccount, account: account === null ? null : { ...account, readSerial: serial }, entitlement: entitlement === null ? null : carryAccrued(store.getSnapshot().entitlement, entitlement) });
    if (account !== null) store.bets.release(readFor, serial);
    decideSetup(store, keyAtRead);
    if (withHistory || (store.getSnapshot().history.length === 0 && quiet?.resting(emptyHistory) !== true)) {
      const read = await client.history(readFor, { limit: 100 }).catch((error: unknown) => {
        if (store.getSnapshot().wallet?.address === wallet.address && actingAddress(store.getSnapshot()) === readFor && store.getSnapshot().accountHistory !== "read") store.patch({ accountHistory: "failed" });
        throw error;
      });
      if (store.getSnapshot().wallet?.address === wallet.address && actingAddress(store.getSnapshot()) === readFor) {
        store.patch({ history: read.events, historyBegins: read.retained_from_ms, accountHistory: "read" });
        if (read.events.length === 0) quiet?.rest(emptyHistoryKey(readFor), UNTIL_EVENT, mark);
      }
    }
    if (store.getSnapshot().wallet?.address === wallet.address && actingAddress(store.getSnapshot()) === readFor) store.clearNotice("accountRead");
  } catch (error) {
    // Lost trust is reported once by the attestation check itself; the account read that waited on the same check stays silent.
    if (error instanceof UntrustedError || store.noteAccess(error)) return;
    // A failure of a read for an account the trader has left says nothing on the account in use now.
    if (store.getSnapshot().wallet?.address !== wallet.address || actingAddress(store.getSnapshot()) !== target) return;
    // Said where the account's figures would be; the next read, on the stream's next event, tries again. A failure that repeats keeps the one message.
    const message = `Your account could not be loaded. ${asSentence(error instanceof Error ? error.message : "the server did not respond")} The app will try again automatically.`;
    if (store.getSnapshot().notices.accountRead?.text !== message) store.notify("accountRead", message);
  }
}
