/**
 * The session-signed path orders, cancels and the two batches take: silent, no wallet prompt. Trading
 * never registers a key (monkey-trading/console#168, #199). With none, setup reopens for an undeclared wallet and a declared one is asked for the key; a registration the
 * node refused sends the request through the wallet instead, so a position can always close; and a
 * key the node no longer admits ends the connection on its first refusal, so the page is never stuck
 * retrying with it and reconnecting brings setup back.
 */

import { EngineError, type ActionResult } from "../engine/client";
import type { Terms, TypedRequest } from "../engine/eip712";
import type { RequestAuth } from "../engine/types";
import type { Wallet } from "../engine/wallet";
import { describeTierRate } from "../messages";
import { actingAddress, accountNameOf } from "../sub-accounts";
import { actingKey, authorizeBrowser } from "./session";
import { notifyFor, subKeyEnded } from "./acting";
import { openSetup } from "./setup";
import { DISCONNECTED, errorText, mayHaveRun, mayHaveRunText, notBusy, REQUEST_TTL_MS, signed, type OnNonceTaken, type Outcome, usableWallet, wentOut } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";
import { KEY_REFUSED, sessionEnded } from "./wallet-session";

/**
 * The refusals that mean the node no longer admits the key: revoked, expired, or unknown to it, as after a restarted chain or a
 * registration that never landed. Before V123 the node answered 401; from it, a revoked or an expired key is a refusal in the log.
 */
const keyDied = (error: unknown): boolean =>
  error instanceof EngineError && (error.reject?.kind === "session_key_revoked" || error.reject?.kind === "session_key_expired" || (error.status === 401 && ["invalid signature", "session key revoked", "session key expired"].includes(error.message)));

/** The error a request stands for that the log refused because its session key is revoked or expired, the form of the 401 from V123; null when it did not. */
function keyDiedInLog(result: ActionResult): EngineError | null {
  for (const event of result.events) {
    if ((event.type !== "order_rejected" && event.type !== "multi_order_rejected") || (event.reason.kind !== "session_key_revoked" && event.reason.kind !== "session_key_expired")) continue;
    return new EngineError(200, event.reason.kind === "session_key_revoked" ? "session key revoked" : "session key expired", event.reason);
  }
  return null;
}

/** The nonce the node named when it refused the whole request in the log for losing its nonce, or null. */
function nonceLostInLog(result: ActionResult): number | null {
  for (const event of result.events) if ((event.type === "order_rejected" || event.type === "multi_order_rejected") && event.reason.kind === "invalid_nonce") return event.reason.expected;
  return null;
}

/**
 * Signs and sends one order, cancel, or batch of them with the session key. A 429 asks the user to
 * wait. Two tabs share one key and its nonce sequence, so a tab can lose the race for a nonce: a
 * cancel signs again with the nonce the node names, and an order is reported, never sent again, since
 * a copy of it may have run. Error cases: as `signed` in `signing`.
 */
export async function sessionSigned(
  store: ConsoleStore,
  surface: NoticeSurface,
  summary: string,
  build: (terms: Terms, account: string) => TypedRequest,
  send: (auth: RequestAuth, wallet: Wallet, account: string) => Promise<ActionResult>,
  onNonceTaken: OnNonceTaken,
): Promise<Outcome> {
  store.clearNotice(surface);
  const wallet = usableWallet(store, "sign", surface);
  if (!wallet) return { ok: false };
  // The account the terminal acts for: the wallet's own, or a sub-account the wallet owns.
  const account = actingAddress(store.getSnapshot()) ?? wallet.address;
  const key = actingKey(store);
  if (key === null) {
    // The ticket's note already says why a refused registration sends each request through the wallet.
    if (store.getSnapshot().sessionRefusal !== null) return signed(store, surface, summary, build, send, onNonceTaken, account, true);
    // An undeclared wallet starts with the popup. A declared one is asked for the signature itself, and presses again.
    if (store.getSnapshot().eligibility === null) openSetup(store);
    else if (await authorizeBrowser(store, surface)) {
      // Named for the account the login was for, and said only while that account is in use.
      const name = account.toLowerCase() === wallet.address.toLowerCase() ? null : accountNameOf(store.getSnapshot(), account);
      notifyFor(store, account, surface, `This browser is now authorized to trade${name === null ? "" : ` on ${name}`}. Please submit your request again.`, "info");
    }
    return { ok: false };
  }
  store.patch({ busy: true });
  /** Whether the request was handed to `send`: from then on it may have run, unless the last gate stopped it (`wentOut`). */
  let sent = false;
  try {
    const { next_nonce, time_ms } = await store.deps.client.nonce(key.address);
    const expiresAt = (time_ms ?? store.getSnapshot().now) + REQUEST_TTL_MS;
    /** Signs and sends once, abandoning silently when the connection ended or changed while the nonce read waited. */
    const attempt = async (nonce: number) => {
      if (store.liveWallet !== wallet) throw DISCONNECTED;
      const typed = build({ nonce, expiresAt }, account);
      const signature = await key.sign(typed);
      if (store.liveWallet !== wallet) throw DISCONNECTED;
      sent = true;
      const result = await send({ nonce, expires_at: expiresAt, signature }, wallet, account);
      // A key the log refused is the key's end, as the 401 before V123 was.
      const dead = keyDiedInLog(result);
      if (dead !== null) throw dead;
      return result;
    };
    try {
      const result = await attempt(next_nonce);
      // Two tabs can pass the node's admission on one nonce: the loser's refusal is then in the log.
      const expected = onNonceTaken === "sign-again" ? nonceLostInLog(result) : null;
      return { ok: true, result: expected === null ? result : await attempt(expected), account };
    } catch (error) {
      if (!(error instanceof EngineError) || error.reject?.kind !== "invalid_nonce") throw error;
      // As `signed`: a cancel is re-signed with the nonce the node names; an order is reported, since a copy may have run.
      if (onNonceTaken === "sign-again") return { ok: true, result: await attempt(error.reject.expected), account };
      throw new EngineError(error.status, "Another request from your account was processed first, so this request was not accepted. If you sent the same request twice, it may already have been executed, so check your positions, orders, withdrawals and history before you try again.");
    }
  } catch (error) {
    const left = wentOut(sent, error);
    if (error === DISCONNECTED || (!left && store.liveWallet !== wallet)) return { ok: false }; // the connection ended mid-action: nothing to report
    if (keyDied(error)) {
      // Only the key that signed has died. The connection may have ended, or another tab's newer key been adopted, while the answer came.
      // Which key it was is the account the request was for, not the account in use now: the trader may have switched while the answer came.
      const forSub = account.toLowerCase() !== wallet.address.toLowerCase();
      if (store.liveWallet === wallet && forSub && store.subKeys.addressOf(account) === key.address.toLowerCase()) subKeyEnded(store, account, surface, key.address);
      else if (store.liveWallet === wallet && !forSub && store.sessionKey?.address === key.address) sessionEnded(store, KEY_REFUSED);
      else if (store.liveWallet === wallet) notifyFor(store, account, surface, "This browser's trading session changed while your request was being sent, so the request was not accepted. Please try again.");
      return { ok: false };
    }
    if (error instanceof EngineError && error.status === 429) {
      notifyFor(store, account, surface, error.tierLimit === null ? "Too many requests have been sent from your account in a short time. Please try again in a moment." : describeTierRate(error.tierLimit));
      return { ok: false };
    }
    if (store.noteAccess(error)) return { ok: false };
    notifyFor(store, account, surface, left && mayHaveRun(error) ? mayHaveRunText(error) : errorText(error));
    // A sent request the node refused, left unanswered, or answered unverifiably may still have run: the account is read again, but not waited for, since every tick can ask that read to run again and the controls would stay busy for as long as ticks keep coming.
    if (left) void store.refresh(true);
    return left && mayHaveRun(error) ? { ok: false, mayHaveRun: { account } } : { ok: false };
  } finally {
    notBusy(store, wallet);
  }
}
