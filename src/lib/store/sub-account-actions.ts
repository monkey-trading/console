/** Opening a sub-account and moving cash between the wallet's accounts: each signed by the owner's own wallet, never by a session key. */

import { openSubAccountTypedData, transferTypedData } from "../engine/eip712-sub-accounts";
import type { EngineEvent, Reject } from "../engine/types";
import { fixedToWire, formatFixedPlaces, parseFixed, type Fixed } from "../fixed";
import { describeReject } from "../messages";
import { OPEN_FROM_MAIN } from "../sub-account-words";
import { accountNameOf, MAIN_NAME, MAX_SUB_ACCOUNTS, subAccountName } from "../sub-accounts";
import { nextIndex } from "../accounts-view";
import { loadAccount } from "./account";
import { accountsKey } from "./accounts-feed";
import { domainOf, signed } from "./signing";
import type { ConsoleStore } from "./store";

/** Reads everything a taken request changed again: the wallet's account and its sub-accounts, and the page's own read of each. The reads are not waited for, as no other action's are. */
function readAgain(store: ConsoleStore): void {
  void store.refresh(true);
  store.houseStats.refresh(accountsKey(store.getSnapshot()));
}

/**
 * Opens the wallet's next sub-account with one wallet signature, and says why on the `accounts` surface when the node refuses it.
 * A refusal for another index than the next, which another tab may have opened, reads the accounts again. True when it opened.
 */
export async function openSubAccount(store: ConsoleStore): Promise<boolean> {
  const index = nextIndex(store.getSnapshot().subAccounts.owned);
  if (index === null) {
    store.notify("accounts", `You already have ${MAX_SUB_ACCOUNTS} sub-accounts, which is the most you can open.`);
    return false;
  }
  const from = store.liveWallet;
  const out = await signed(store, "accounts", `open ${subAccountName(index)}`, (t, account) => openSubAccountTypedData(domainOf(store), account, index, t), (auth, wallet) =>
    store.deps.client.subAccounts.open({ account: wallet.address, index, auth }), "report",
  );
  if (!out.ok || store.liveWallet !== from) return false; // a connection that changed while it was out says nothing of its answer
  const refused = out.result.events.find((e): e is Extract<EngineEvent, { type: "sub_account_rejected" }> => e.type === "sub_account_rejected");
  if (refused !== undefined) store.notify("accounts", describeOpenReject(refused.reason));
  // The next index comes from the wallet's account read, so it is waited for until it lists what opened (a few tries, since a failed read is swallowed by the store): a second press must not ask for the index just opened.
  // It reads the wallet's own account itself, outside the shared refresh queue, which streamed ticks can keep running without end.
  const wallet = store.liveWallet;
  for (let tries = 0; tries < 8; tries += 1) {
    await loadAccount(store, false);
    if (refused !== undefined || store.liveWallet !== wallet || store.getSnapshot().subAccounts.owned.length > index) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  void store.refresh(true);
  store.houseStats.refresh(accountsKey(store.getSnapshot()));
  if (refused === undefined && store.liveWallet === from && store.getSnapshot().subAccounts.owned.length <= index) store.notify("accounts", `${subAccountName(index)} was opened, but your accounts have not updated yet. The app will try again automatically.`, "info");
  return refused === undefined;
}

/** What a refused opening says: the engine's reason for a sub-account that opens another is the withdrawal's too, so here it is told as the opening's. */
const describeOpenReject = (reason: Reject): string => (reason.kind === "sub_account_refused" ? OPEN_FROM_MAIN : describeReject(reason));

/** What a refused transfer says: the engine's words, but for the cash that may leave, which is a transfer's to say and not a withdrawal's. */
function describeTransferReject(reason: Reject, from: string): string {
  return reason.kind === "insufficient_funds" ? `Insufficient funds. You can transfer at most $${formatFixedPlaces(parseFixed(reason.available) ?? 0n, 2)} from ${from} at the moment.` : describeReject(reason);
}

/**
 * Moves `amount` from the wallet's account `from` to its account `to`, in one wallet signature on `from`'s nonce, and says why on
 * the `transfer` surface when the node refuses it. True when the cash moved.
 */
export async function transferCash(store: ConsoleStore, from: string, to: string, amount: Fixed): Promise<boolean> {
  const wire = fixedToWire(amount);
  const state = store.getSnapshot();
  const fromName = accountNameOf(state, from) ?? MAIN_NAME;
  const toName = accountNameOf(state, to) ?? MAIN_NAME;
  const from_ = store.liveWallet;
  const out = await signed(store, "transfer", `transfer ${wire} USDC from ${fromName} to ${toName}`, (t) => transferTypedData(domainOf(store), from, to, wire, t), (auth) =>
    store.deps.client.subAccounts.transfer({ account: from, to, amount: wire, auth }), "report", from,
  );
  if (!out.ok || store.liveWallet !== from_) return false;
  const refused = out.result.events.find((e): e is Extract<EngineEvent, { type: "transfer_rejected" }> => e.type === "transfer_rejected");
  if (refused !== undefined) store.notify("transfer", describeTransferReject(refused.reason, fromName));
  readAgain(store);
  return refused === undefined;
}
