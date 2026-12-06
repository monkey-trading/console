/**
 * The account the terminal acts for (monkey-trading/console#561): the wallet's main account, or one of
 * its sub-accounts. The selection is remembered per wallet in the browser, beside each sub-account's
 * session key, and is believed only once a read of the wallet's own account lists the
 * sub-account; a sub-account that is gone, or a browser that denies storage, leaves the main account.
 */

import { loadSessionKey, removeOwnedKeys, removeSessionKey } from "../engine/session-key-store";
import type { StreamMessage } from "../engine/types";
import type { Wallet } from "../engine/wallet";
import { accountNameOf, actingAddress, isActing, MAIN_NAME, offersSubAccounts, ownedAddresses, type OwnedAccount } from "../sub-accounts";
import { accountsKey } from "./accounts-feed";
import { creditDeposits } from "./deposits";
import { eventAccount } from "./feed";
import { keyScope } from "./session";
import { confirmedNow } from "./unconfirmed";
import { revokeClears } from "../setup-steps";
import { noteSessionRevoked } from "./wallet-session";
import { type NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/** The surfaces of the account in use, which a change of account clears. */
const ACCOUNT_SURFACES: readonly NoticeSurface[] = ["ticket", "orders", "positions", "levels", "accountRead", "notesSubscribe", "notesRedeem", "basket", "bet", "betHoldings"];

const choiceName = (store: ConsoleStore, owner: string): string => `monkeytrading.account.${store.deps.client.deployment.chainId}.${store.deps.client.deployment.vault.toLowerCase()}.${owner.toLowerCase()}`;

/** The sub-account this browser remembers for `owner`, by lower-case address, or null: none, or storage that cannot be read. */
function rememberedAccount(store: ConsoleStore, owner: string): string | null {
  try {
    const raw = store.deps.persistence?.getItem(choiceName(store, owner)) ?? null;
    return raw !== null && /^0x[0-9a-f]{40}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Whether this browser remembers a sub-account for `owner`. */
export const hasRememberedAccount = (store: ConsoleStore, owner: string): boolean => rememberedAccount(store, owner) !== null;

/** Remembers the selection, or forgets it for the main account; best effort, as every stored convenience is. */
function remember(store: ConsoleStore, owner: string, acting: string | null): void {
  try {
    if (acting === null) store.deps.persistence?.removeItem(choiceName(store, owner));
    else store.deps.persistence?.setItem(choiceName(store, owner), acting);
  } catch {
    // storage denied or full: the selection is simply not remembered
  }
}

/** The sub-accounts a read of the wallet's own account lists, in index order, ignoring any entry that is not an address and an index. */
export function ownedFrom(listed: readonly { index: number; account: string }[] | undefined): OwnedAccount[] {
  return (listed ?? []).filter((a) => Number.isInteger(a.index) && a.index >= 0 && typeof a.account === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.account)).map((a) => ({ index: a.index, account: a.account.toLowerCase() })).sort((a, b) => a.index - b.index);
}

/**
 * The account to act for once `owned` is listed: the selection, or on a wallet's first read what a move to another server carried or its
 * browser remembers, when `owned` still holds it; otherwise the main account (null). It changes nothing: `commitSettled` does, once the read
 * is known to be the wallet's and current. `gone` is a wanted account that is not the wallet's any more.
 */
export function settleActing(store: ConsoleStore, owner: string, owned: readonly OwnedAccount[]): { acting: string | null; gone: boolean; restorable: boolean; deferred: boolean } {
  const state = store.getSnapshot();
  const { acting, read } = state.subAccounts;
  // Nothing is restored where no switcher shows it: for a read-only account, which keeps the account named, or before the server is known to run V98.
  const restorable = state.wallet?.readOnly !== true && offersSubAccounts(state.protocolVersion);
  const wanted = acting ?? (read || !restorable ? null : store.subKeys.selection ?? rememberedAccount(store, owner));
  const found = wanted !== null && owned.some((o) => o.account === wanted);
  // A first read with a choice remembered and the server's version not yet known waits for it, once, so the main account is not shown for a moment first.
  const deferred = !restorable && state.wallet?.readOnly !== true && state.protocolVersion === null && !read && !store.subKeys.deferred && (store.subKeys.selection ?? rememberedAccount(store, owner)) !== null;
  return { acting: found ? wanted : null, gone: wanted !== null && !found, restorable, deferred };
}

/** What `settleActing` decided, now that the read is current: a vanished choice is forgotten, and a restored one takes up the key this browser stored for it, with no signature. */
export function commitSettled(store: ConsoleStore, owner: string, settled: { acting: string | null; gone: boolean; restorable: boolean }): void {
  if (!settled.restorable) return;
  if (settled.gone) remember(store, owner, null);
  store.subKeys.selection = null;
  if (settled.acting !== null && store.liveWallet !== null) adoptSubKey(store, store.liveWallet, settled.acting);
}

/** Takes up the stored key of the sub-account `acting` for this browser, if it holds a live one, with no signature. */
function adoptSubKey(store: ConsoleStore, wallet: Wallet, acting: string | null): void {
  const storage = store.deps.persistence;
  const now = confirmedNow(store);
  if (acting === null || storage === undefined || store.subKeys.live(acting, now) !== null) return;
  const found = loadSessionKey(storage, keyScope(store, wallet, acting), now);
  if (found.kind === "live") store.subKeys.install(acting, found.signer, found.expiresAt);
}

/** Makes `acting` (a sub-account's address, or null for the main account) the account the terminal acts for, and reads it. A sub-account the wallet does not own is ignored. */
export function chooseAccount(store: ConsoleStore, target: string | null): void {
  const state = store.getSnapshot();
  const wallet = store.liveWallet;
  if (state.wallet === null || wallet === null) return;
  const next = target === null || target.toLowerCase() === state.wallet.address.toLowerCase() ? null : target.toLowerCase();
  if (next === state.subAccounts.acting) return;
  if (next !== null && !state.subAccounts.owned.some((o) => o.account === next)) return;
  remember(store, state.wallet.address, next);
  store.sessionLogin = null; // a login in flight finishes for the account it began for
  adoptSubKey(store, wallet, next);
  applyActing(store, next);
  void store.refresh(true);
}

/** Switches the held state of the account to `acting` (null for the main account); screens show the account as not read until its read lands: what was read or streamed for the other is dropped, as for another wallet. */
export function applyActing(store: ConsoleStore, acting: string | null, keepOutcomes = false): void {
  const state = store.getSnapshot();
  if (state.wallet === null) return;
  const address = (acting ?? state.wallet.address).toLowerCase();
  store.ledger.walletChanged(address);
  store.quiet.accountEvent(); // its reads start fresh: no rest of the other account's holds
  store.patch({
    subAccounts: { ...state.subAccounts, acting },
    account: null, accountRead: false, history: [], historyBegins: null, accountHistory: "waiting", quotes: {}, quoteError: null, quoted: [], sessionRefusal: null,
    // Only what belongs to the account goes: the wallet's own notices (an account's close-out, Funding, the exit, staking) stay.
    notices: keepOutcomes ? state.notices : Object.fromEntries(Object.entries(state.notices).filter(([surface]) => !ACCOUNT_SURFACES.includes(surface as NoticeSurface))),
    feed: store.feedHold.keep(state.feed, (line) => line.account === undefined || line.account === address),
  });
}

/** Puts `text` on `surface` only while the terminal still acts for `account`, the account a request went out for: a refusal of an order says nothing on the screen of another account the trader has switched to. */
export function notifyFor(store: ConsoleStore, account: string, surface: NoticeSurface, text: string, tone: "error" | "info" = "error"): void {
  if (isActing(store.getSnapshot(), account)) store.notify(surface, text, tone);
}

/** A sub-account's key `key` was refused as dead while it signed: it is forgotten, and its stored entry too unless another tab has stored a newer key since, and the request, which did not run, is asked for again where the account is still in use. */
export function subKeyEnded(store: ConsoleStore, account: string, surface: NoticeSurface, key: string): void {
  const wallet = store.liveWallet;
  store.subKeys.drop(account);
  if (wallet !== null && store.deps.persistence !== undefined) removeSessionKey(store.deps.persistence, keyScope(store, wallet, account), key);
  if (!isActing(store.getSnapshot(), account)) return;
  const name = accountNameOf(store.getSnapshot(), account) ?? MAIN_NAME;
  store.notify(surface, `The trading session of this browser for ${name} has ended, so your request was not accepted. Submit it again to authorize this browser once more.`);
}

/** A stream message revoked the key a sub-account of this browser holds: it is forgotten, and its next request authorizes again. */
export function noteSubKeysRevoked(store: ConsoleStore, events: StreamMessage["events"]): void {
  const wallet = store.liveWallet;
  for (const e of events) {
    if (e.type !== "session_key_revoked") continue;
    // A freed slot of the account in use lets it ask for a key again, whichever key was revoked.
    const refusal = store.getSnapshot().sessionRefusal;
    if (isActing(store.getSnapshot(), e.account) && store.getSnapshot().subAccounts.acting !== null && refusal !== null && revokeClears(refusal)) store.patch({ sessionRefusal: null });
    if (store.subKeys.addressOf(e.account) !== e.session_key.toLowerCase()) continue;
    store.subKeys.drop(e.account);
    if (wallet !== null && store.deps.persistence !== undefined) removeSessionKey(store.deps.persistence, keyScope(store, wallet, e.account), e.session_key);
  }
}

/**
 * A user's Disconnect leaves nothing of the connection in the browser: the stored selection, and the stored key of every
 * sub-account the wallet owns, whether or not this page load took it up.
 */
export function forgetAccounts(store: ConsoleStore, wallet: Wallet): void {
  const storage = store.deps.persistence;
  if (storage !== undefined) {
    const { owned } = store.getSnapshot().subAccounts;
    for (const account of new Set([...store.subKeys.accounts(), ...owned.map((a) => a.account)])) removeSessionKey(storage, keyScope(store, wallet, account));
    // Keys this page load never took up name their wallet in the entry.
    removeOwnedKeys(storage, wallet.address);
  }
  remember(store, wallet.address, null);
  store.subKeys.clear();
}

/**
 * A command a chain point has confirmed, for what may act only on a confirmed message: one of the wallet's accounts' revoked keys are
 * dropped, which no read could restore, and a deposit to the main account is counted as credited.
 */
export function confirmedOwnEvents(store: ConsoleStore, message: StreamMessage): void {
  const owned = ownedAddresses(store.getSnapshot());
  if (!message.events.some((event) => owned.includes(eventAccount(event) ?? ""))) return;
  noteSessionRevoked(store, message.events);
  noteSubKeysRevoked(store, message.events);
  const mine = store.getSnapshot().wallet?.address.toLowerCase();
  if (mine !== undefined) creditDeposits(store, message.events, mine);
}

/**
 * Events of one of the wallet's accounts, as the stream shows them: the account in use is read at once, not at the next rest's end, with its
 * history when the events are its own or `withHistory` says its history changed without them, as a held bet's settlement does.
 */
export function ownEvents(store: ConsoleStore, events: StreamMessage["events"], withHistory = false): void {
  store.quiet.accountEvent();
  const acting = actingAddress(store.getSnapshot())?.toLowerCase();
  void store.refresh(withHistory || events.some((e) => eventAccount(e) === acting));
  store.houseStats.refresh(accountsKey(store.getSnapshot())); // the Accounts page's figures follow the stream
}
