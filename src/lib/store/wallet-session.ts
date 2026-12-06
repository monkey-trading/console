/**
 * Ending a wallet's connection: the user's Disconnect, a session the wallet app ended, a session key
 * that died, and another tab's removal of the shared key. Every way out removes the key's stored entry
 * but the last, whose tab already did. What keeps a connection honest about its key lives here too:
 * the sequenced clock passing its expiry, a stream `session_key_revoked` naming it, and the `storage`
 * event another tab's write fires (monkey-trading/console#168).
 */

import { loadSessionKey, readStoredKey, removeSessionKey, sessionKeyName, sweepSessionKeys, type StoredKey } from "../engine/session-key-store";
import { subscribeConfirmed } from "../engine/client";
import type { StreamMessage } from "../engine/types";
import type { Wallet } from "../engine/wallet";
import { clearChoice, clearChoiceIf, type WalletChoice } from "../engine/wallet-persist";
import { asSentence } from "../format";
import { errorText } from "./signing";
import { confirmedOwnEvents, forgetAccounts } from "./acting";
import { installKey, keyScope, liveSessionKey, revokeSession } from "./session";
import { revokeClears } from "../setup-steps";
import { NO_SUB_ACCOUNTS } from "../sub-accounts";
import { NO_SETUP, NO_USDC } from "./state";
import type { ConsoleStore } from "./store";

/** The state a wallet change clears: everything read or streamed for the account before. */
export const NO_ACCOUNT = { account: null, mainAccount: null, subAccounts: NO_SUB_ACCOUNTS, eligibility: null, queue: [], history: [], historyBegins: null, quotes: {}, quoteError: null, quoted: [], authorizations: [], approvals: [], approvalsNext: null, approvalsBegins: null, payoutsRead: null, payoutChecks: {}, payoutsProblem: null, paid: [], unpaid: [], entitlement: null, emissionsVault: null };

/** The rest a change of connection clears: its key's expiry and refusal, its setup, its wallet's USDC, and a wallet request the old wallet may never answer, so the next connection's buttons are not stuck behind it. */
export const NO_SESSION = { sessionExpiresAt: 0, sessionRefusal: null, setup: NO_SETUP, walletUsdc: NO_USDC, busy: false, prompt: null, promptAt: null };

/** Why a connection ended, as the notice beside the Connect button says it. */
export const KEY_EXPIRED = "Your trading session in this browser has expired, so your wallet has been disconnected. Connect your wallet again to start a new session.";
export const KEY_REVOKED = "Your trading session in this browser has been revoked, so your wallet has been disconnected. Connect your wallet again to start a new session.";
export const KEY_REFUSED = "The server no longer accepts this browser's trading session, so your wallet has been disconnected. Connect your wallet again to start a new session.";
const KEY_ENDED_ELSEWHERE = "Your trading session was ended in another tab, so your wallet has also been disconnected in this tab. Connect your wallet again to start a new session.";
export const WALLET_LEFT = "Your wallet no longer shares an account with this site, possibly because it has been locked, so it has been disconnected. Connect your wallet again to continue.";

/** Ends a wallet's connection in the background, telling the user if that fails. */
export function release(store: ConsoleStore, wallet: Wallet | null): void {
  wallet?.disconnect?.().catch((error: unknown) => store.notify("wallet", `Your wallet's session could not be closed. ${asSentence(errorText(error))}`));
}

/**
 * The user's Disconnect: drops the wallet, forgets the stored connection choice, so a reload does
 * not reconnect it, and removes the stored key whether or not the wallet goes on to sign its
 * revocation. A read-only watch account never stored either, so disconnecting it leaves those of
 * the connection it stands in front of.
 */
export function disconnectWallet(store: ConsoleStore): void {
  const wallet = store.liveWallet;
  if (store.deps.persistence !== undefined && store.getSnapshot().wallet?.readOnly !== true) {
    clearChoice(store.deps.persistence);
    if (wallet !== null) removeSessionKey(store.deps.persistence, keyScope(store, wallet));
    if (wallet !== null) forgetAccounts(store, wallet);
  }
  dropWallet(store);
}

/**
 * The wallet app ended WalletConnect session `topic`: disconnects it and tells the user. The
 * stored choice is forgotten only if it names that session; another tab may have saved a newer
 * one, and an injected choice names no session.
 */
export function walletSessionEnded(store: ConsoleStore, topic: string): void {
  if (store.liveWallet?.label !== "WalletConnect") return;
  if (store.deps.persistence !== undefined) {
    clearChoiceIf(store.deps.persistence, { kind: "walletconnect", topic });
    removeHeldKey(store, store.liveWallet);
    forgetAccounts(store, store.liveWallet);
  }
  // The dead session cannot sign a revocation, so the key's registration is left to expire.
  dropWallet(store, false);
  store.notify("wallet", "Your wallet ended the WalletConnect session, so it has been disconnected from this app.", "info");
}

/**
 * This connection's key is dead, by its expiry, a revocation, or the node's refusal: disconnects with
 * no prompt, forgets the stored choice and key, and says why beside the Connect button, unless the
 * user's own revocation ended it (`why` null). Reconnecting brings setup back at the
 * key's step. Another tab's wider choice stays: only this connection's own is forgotten.
 */
export function sessionEnded(store: ConsoleStore, why: string | null): void {
  const wallet = store.liveWallet;
  if (wallet === null) return;
  if (store.deps.persistence !== undefined) {
    clearChoiceIf(store.deps.persistence, ownChoice(wallet));
    removeHeldKey(store, wallet);
  }
  dropWallet(store, false);
  if (why !== null) store.notify("wallet", why, "info");
}

/**
 * The wallet shares no account with the page any more, locked or with the site disconnected in it
 * (monkey-trading/console#289): disconnects with no prompt, forgets the stored choice that names this
 * connection, so a reload does not ask the wallet again, and says why. The account's key stays
 * stored, so connecting it again needs no signature; nothing can sign its revocation now.
 */
export function walletLeft(store: ConsoleStore): void {
  const wallet = store.liveWallet;
  if (wallet === null) return;
  if (store.deps.persistence !== undefined) clearChoiceIf(store.deps.persistence, ownChoice(wallet));
  forgetAccounts(store, wallet);
  dropWallet(store, false);
  store.notify("wallet", WALLET_LEFT, "info");
}

/** The stored choice that names this connection. */
const ownChoice = (wallet: Wallet): WalletChoice => (wallet.topic === undefined ? { kind: "injected" } : { kind: "walletconnect", topic: wallet.topic });

/** Removes the stored entry while it holds the key this connection holds; another tab's newer key stays. */
function removeHeldKey(store: ConsoleStore, wallet: Wallet): void {
  if (store.deps.persistence !== undefined && store.sessionKey !== null) removeSessionKey(store.deps.persistence, keyScope(store, wallet), store.sessionKey.address);
}

/** Drops this connection's key with no disconnect, for a node that cannot hold it (`decideSetup`); setup then asks for a new one. */
export function forgetSessionKey(store: ConsoleStore): void {
  if (store.liveWallet !== null) removeHeldKey(store, store.liveWallet);
  store.sessionKey = null;
  store.patch({ sessionExpiresAt: 0 });
}

/**
 * Adopts the key stored for this wallet's account, chain and vault, when this connection has none,
 * with no signature. What it found says what to do about one that has expired.
 */
export function adoptStoredKey(store: ConsoleStore, wallet: Wallet): StoredKey["kind"] {
  const storage = store.deps.persistence;
  if (storage === undefined || wallet.readOnly === true || liveSessionKey(store) !== null) return "none";
  const found = loadSessionKey(storage, keyScope(store, wallet), store.getSnapshot().now);
  if (found.kind === "live") installKey(store, found.signer, found.expiresAt);
  return found.kind;
}

/** A key of this account was revoked: a refusal for the live-key cap no longer holds, so setup asks for a key again. Another kind of refusal stays. */
export function revocationFreesSlot(store: ConsoleStore): void {
  const refusal = store.getSnapshot().sessionRefusal;
  // The wallet's own keys count against the main account's cap; a sub-account's refusal is its own.
  if (store.getSnapshot().subAccounts.acting !== null) return;
  if (refusal !== null && revokeClears(refusal)) store.patch({ sessionRefusal: null });
}

/**
 * The main account's key is dead, by expiry or revocation. While the terminal acts for a sub-account it does not end
 * the connection: the key alone is dropped, and the main account's next request authorizes this browser again.
 */
export function mainKeyDied(store: ConsoleStore, why: string | null): void {
  if (store.getSnapshot().subAccounts.acting === null) sessionEnded(store, why);
  else forgetSessionKey(store);
}

/**
 * The stream said `session_key_revoked` for this account: a freed key slot clears a cap refusal, and
 * a revocation that names this browser's key disconnects.
 */
export function noteSessionRevoked(store: ConsoleStore, events: StreamMessage["events"]): void {
  const account = store.liveWallet?.address.toLowerCase();
  if (account === undefined) return;
  const revoked = events.flatMap((e) => (e.type === "session_key_revoked" && e.account.toLowerCase() === account ? [e.session_key.toLowerCase()] : []));
  if (revoked.length === 0) return;
  revocationFreesSlot(store);
  const held = store.sessionKey?.address.toLowerCase();
  if (held !== undefined && revoked.includes(held)) mainKeyDied(store, KEY_REVOKED);
}

/**
 * Another tab wrote `name` (null when it cleared the whole storage), as the `storage` event reports
 * it. The event is queued, so its value may predate a write this tab has made since; the handler
 * reads the scope's entry as storage holds it now. A live key for this account is adopted, so a tab
 * finishes setup with the tab that did it. Storage holding no key, or one this console would not
 * use, disconnects a tab that held a key, with no prompt, and forgets the stored choice if it names
 * this connection; the tab that removed the key revokes it.
 */
export function storedKeyChanged(store: ConsoleStore, name: string | null): void {
  const wallet = store.liveWallet;
  const storage = store.deps.persistence;
  if (wallet === null || wallet.readOnly === true || storage === undefined) return;
  const scope = keyScope(store, wallet);
  // The key of the sub-account in use ended in another tab, which is what a Disconnect there does to every key of the wallet: this tab ends as it does for the main key.
  const acting = store.getSnapshot().subAccounts.acting;
  if (acting !== null && (name === null || name === sessionKeyName(keyScope(store, wallet, acting)))) {
    let stored: string | null = null;
    try {
      stored = storage.getItem(sessionKeyName(keyScope(store, wallet, acting)));
    } catch {
      return; // storage denied: what it holds cannot be told, so this tab keeps its key
    }
    const held = readStoredKey(stored, keyScope(store, wallet, acting), store.getSnapshot().now);
    if (held.kind !== "live" && store.subKeys.addressOf(acting) !== undefined) {
      clearChoiceIf(storage, ownChoice(wallet));
      dropWallet(store, false);
      store.notify("wallet", KEY_ENDED_ELSEWHERE, "info");
      return;
    }
  }
  if (name !== null && name !== sessionKeyName(scope)) return;
  const { now, sessionExpiresAt } = store.getSnapshot();
  let raw: string | null;
  try {
    raw = storage.getItem(sessionKeyName(scope));
  } catch {
    return; // storage denied: what it holds cannot be told, so this tab keeps its key
  }
  const found = readStoredKey(raw, scope, now);
  if (found.kind === "live") {
    if (found.signer.address !== store.sessionKey?.address || found.expiresAt !== sessionExpiresAt) installKey(store, found.signer, found.expiresAt);
    return;
  }
  if (sessionExpiresAt === 0) return; // this tab holds no key, so nothing of it has ended
  // With a sub-account in use and its own key, the main key's end is this tab's to take quietly, as its own expiry would be.
  if (store.getSnapshot().subAccounts.acting !== null) return forgetSessionKey(store);
  clearChoiceIf(storage, ownChoice(wallet));
  dropWallet(store, false);
  store.notify("wallet", KEY_ENDED_ELSEWHERE, "info");
}

/**
 * Follows the sequenced clock for as long as the store runs: the moment it passes the key's expiry
 * the connection ends. Once a connection has adopted its own entry, the first clock this page knows
 * sweeps the dead entries no connection may come back to; sooner would take a reload's own expired
 * key away from it before the reload could say so. Both delete stored keys, which nothing restores, so
 * with a client that confirms commands apart from showing them they read the time of the newest
 * confirmed command, never a time a frame no chain point confirmed moved the clock to. It also takes
 * the confirmed commands that drop a revoked key or count a credited deposit (`confirmedOwnEvents`).
 * Returns the unsubscribe.
 */
export function followSessionKey(store: ConsoleStore): () => void {
  let swept = false;
  const separate = store.deps.client.subscribeConfirmed !== undefined;
  let confirmedMs = 0;
  const check = () => {
    const { now: shownNow, sessionExpiresAt, setup } = store.getSnapshot();
    const now = separate ? Math.min(shownNow, confirmedMs) : shownNow;
    if (!swept && now > 0 && setup.decided && store.deps.persistence !== undefined) {
      swept = true;
      sweepSessionKeys(store.deps.persistence, now);
    }
    if (sessionExpiresAt > 0 && sessionExpiresAt <= now) mainKeyDied(store, KEY_EXPIRED);
  };
  // A revocation, which drops a stored key, is taken only from a command a chain point has confirmed.
  const stopConfirmed = subscribeConfirmed(store.deps.client, (message) => {
    confirmedMs = Math.max(confirmedMs, message.ts);
    confirmedOwnEvents(store, message);
    check();
  });
  const stopExpiry = store.subscribe(check);
  return () => {
    stopExpiry();
    stopConfirmed();
  };
}

/**
 * Drops the wallet and any session key. With `revoke` (the user's Disconnect), a live session key
 * is revoked first, best effort, while the wallet's session can still sign; the revocation and
 * release are the store's `walletCleanup`, which the next connect awaits so a WalletConnect relay
 * is never closed under a fresh pairing.
 */
function dropWallet(store: ConsoleStore, revoke = true): void {
  const wallet = store.liveWallet;
  const key = liveSessionKey(store);
  store.liveWallet = null;
  store.sessionKey = null;
  store.sessionLogin = null; // a login in flight installs nothing: its wallet no longer matches
  store.subKeys.clear();
  store.setWallet(null);
  store.patch({ ...NO_ACCOUNT, ...NO_SESSION, walletChain: null });
  void store.deps.client.readChainThrough(null);
  store.walletCleanup = revoke && wallet && !wallet.readOnly && key !== null ? revokeThenRelease(store, wallet, key) : Promise.resolve(release(store, wallet));
}

/** Revokes the session key, then ends the wallet's session; the wallet is gone either way. */
async function revokeThenRelease(store: ConsoleStore, wallet: Wallet, key: NonNullable<ConsoleStore["sessionKey"]>): Promise<void> {
  await revokeSession(store, wallet, key);
  release(store, wallet);
}
