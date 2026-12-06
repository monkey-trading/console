/** The shared plumbing of a wallet-signed request: gating, nonce terms, the wallet prompt, and the signed-and-sent path with its nonce handling. */

import { signBlock } from "../engine/attestation";
import { EngineError, type ActionResult } from "../engine/client";
import { requestDomain, type Terms, type TypedRequest } from "../engine/eip712";
import { declinedByUser } from "../engine/provider-errors";
import type { Reject, RequestAuth } from "../engine/types";
import { NotSentError, UntrustedError } from "../engine/trust-errors";
import type { Progress, Wallet } from "../engine/wallet";
import { describeReject, describeTierRate } from "../messages";
import { describeSubAccountError } from "../sub-account-words";
import type { BlockReason, NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";
import { notifyFor } from "./acting";
import { offChain } from "./wallet-chain";

/** A signed request stays valid this long past the node's signed time, within the engine's five-minute cap (`MAX_EXPIRY_AHEAD_MS`). */
export const REQUEST_TTL_MS = 120_000;

/** The sentinel an abandoned action throws when its connection ends between a wait and the send. */
export const DISCONNECTED = new Error("Your wallet disconnected before the request could be sent.");

/** A refusal shown to the user, never thrown past an action; one that may have run anyway, with no answer or one that did not verify, names the account it was for. */
export type Outcome = { ok: true; result: ActionResult; /** The account the request was for. */ account: string } | { ok: false; mayHaveRun?: { account: string } };

/** The connected wallet when the console may use it now; otherwise says why on `surface`, the control the user pressed, and returns null. */
export function usableWallet(store: ConsoleStore, action: string, surface: NoticeSurface): Wallet | null {
  const wallet = store.liveWallet;
  const state = store.getSnapshot();
  if (!wallet) {
    store.notify(surface, "Connect a wallet to continue.");
    return null;
  }
  const blocked = signBlock(state.attestation, state.stream, state.wallet?.readOnly === true);
  if (blocked !== null) {
    store.notify(surface, `You cannot ${action} at the moment because ${blocked}.`);
    return null;
  }
  return wallet;
}

/**
 * Runs one wallet step for `owner`, the connection that asked, showing `prompt` on `surface` while the wallet waits
 * for the user; the step reports what each part of it waits for through the `Progress` it is given. A
 * change of connection already cleared the prompt and the next wallet's may be showing, so a step of an
 * old connection neither writes nor clears it. Null is a revocation, which runs once its connection has
 * been dropped and until another adopts. While the connected wallet says it is on another chain, its
 * step is refused with the sentence that asks to switch back (monkey-trading/console#289).
 */
export async function prompting<T>(store: ConsoleStore, owner: Wallet | null, surface: NoticeSurface, prompt: string, step: (progress: Progress) => Promise<T>): Promise<T> {
  const current = () => store.liveWallet === owner;
  const away = owner === null || !current() ? null : offChain(store);
  if (away !== null) throw new Error(away);
  if (current()) store.patch({ prompt, promptAt: surface });
  try {
    return await step((waitingFor) => {
      if (current()) store.patch({ prompt: waitingFor, promptAt: surface });
    });
  } finally {
    if (current()) store.patch({ prompt: null, promptAt: null });
  }
}

/** Whether `error` is the user declining in a wallet whose connection has since ended: nothing happened, and the connection that came next never asked. A transaction that failed is still told, whoever is connected. */
export const abandoned = (store: ConsoleStore, wallet: Wallet, error: unknown): boolean => store.liveWallet !== wallet && declinedByUser(error);

/** Ends `wallet`'s request's busy state. A change of connection already did, and the next wallet's own request may hold it now. */
export function notBusy(store: ConsoleStore, wallet: Wallet): void {
  if (store.liveWallet === wallet) store.patch({ busy: false });
}

/** How a request answered 409 (its nonce already used) is handled: a cancel or a declaration re-signs with the nonce the node names, since running it twice does nothing more; an order or a withdrawal does not, since a copy of it may have run first. */
export type OnNonceTaken = "sign-again" | "report";

/** The domain the client's deployment signs under. */
export const domainOf = (store: ConsoleStore) => requestDomain(store.deps.client.deployment.chainId, store.deps.client.deployment.vault);

/**
 * Signs and sends one request for a node whose attestation the console accepts: the nonce from
 * its signed answer, the expiry from that answer's signed time. A refusal shows only after the
 * account is read again, so the screen holds what the node holds when the user reads why. A refusal
 * or failure is put on `surface`, the control the user pressed.
 */
export async function signed(
  store: ConsoleStore,
  surface: NoticeSurface,
  summary: string,
  build: (terms: Terms, account: string) => TypedRequest,
  send: (auth: RequestAuth, wallet: Wallet, account: string) => Promise<ActionResult>,
  onNonceTaken: OnNonceTaken,
  forAccount?: string,
  /** Whether a failure is said only while the terminal still acts for `forAccount`: for a request of the account in use, as a trade is, and not for the wallet's own, as Funding's are. */
  gated = false,
): Promise<Outcome> {
  store.clearNotice(surface);
  const wallet = usableWallet(store, "sign", surface);
  if (!wallet) return { ok: false };
  // The account the request is for: the wallet's own, or a sub-account the wallet signs for as its owner.
  const account = forAccount ?? wallet.address;
  store.patch({ busy: true });
  /** Whether the request was handed to `send`: from then on it may have run, unless the last gate stopped it (`wentOut`). */
  let sent = false;
  try {
    const { next_nonce, time_ms } = await store.deps.client.nonce(account);
    const expiresAt = (time_ms ?? store.getSnapshot().now) + REQUEST_TTL_MS;
    const attempt = async (nonce: number) => {
      // The connection may have ended while the nonce read waited: its wallet is not asked.
      if (store.liveWallet !== wallet) throw DISCONNECTED;
      const typed = build({ nonce, expiresAt }, account);
      const signature = await prompting(store, wallet, surface, `Confirm the request in your wallet to ${summary}.`, () => wallet.sign({ summary, typed }));
      // Or while the wallet asked: nothing goes out for a connection that ended.
      if (store.liveWallet !== wallet) throw DISCONNECTED;
      sent = true;
      return send({ nonce, expires_at: expiresAt, signature }, wallet, account);
    };
    try {
      return { ok: true, result: await attempt(next_nonce), account };
    } catch (error) {
      if (!(error instanceof EngineError) || error.reject?.kind !== "invalid_nonce") throw error;
      if (onNonceTaken === "report") throw new EngineError(error.status, "Another request from your account was processed first, so this request was not accepted. If you sent the same request twice, it may already have been executed, so check your positions, orders, withdrawals and history before you try again.");
      return { ok: true, result: await attempt(error.reject.expected), account };
    }
  } catch (error) {
    const left = wentOut(sent, error);
    // A wallet that declines or fails after its connection ended has nothing to tell the connection that came next.
    if (error === DISCONNECTED || (!left && store.liveWallet !== wallet)) return { ok: false };
    if (store.noteAccess(error)) return { ok: false };
    const said = left && mayHaveRun(error) ? mayHaveRunText(error) : errorText(error);
    if (gated) notifyFor(store, account, surface, said);
    else store.notify(surface, said);
    // A sent request the node refused, left unanswered, or answered unverifiably may still have run: the account is read again, but not waited for, since every tick can ask that read to run again and the controls would stay busy for as long as ticks keep coming.
    if (left) void store.refresh(true);
    return left && mayHaveRun(error) ? { ok: false, mayHaveRun: { account } } : { ok: false };
  } finally {
    notBusy(store, wallet);
  }
}

/** What the console adds for a request that went out with no answer it can judge. */
export const MAY_HAVE_RUN = " The request may still have been executed, so check your positions, orders, withdrawals and history before you try again.";

/**
 * What a sent request that may still have run says: its error, with the warning folded into the error's first sentence, so the message
 * has no more sentences than the error: "The server did not respond, and the request may still have been executed, so check …".
 */
export function mayHaveRunText(error: unknown): string {
  const text = errorText(error);
  const end = /\.(?=\s|$)/.exec(text);
  if (end === null) return `${text}${MAY_HAVE_RUN}`;
  return `${text.slice(0, end.index)}, and the request may still have been executed, so check your positions, orders, withdrawals and history before you try again.${text.slice(end.index + 1)}`;
}

/** Whether a failed request left the page: it was handed to `send`, and the last gate inside that did not stop it. */
export const wentOut = (handedToSend: boolean, error: unknown): boolean => handedToSend && !(error instanceof NotSentError);

/** Whether a sent request may have run: only a refusal the node signed, or a stop before it left, says it did not; no answer, or one that does not verify, says nothing. */
export function mayHaveRun(error: unknown): boolean {
  return error instanceof UntrustedError || (error instanceof EngineError && error.status === 0);
}

/** What the console says an unexpected error was, naming the node's refusal when it carried one. */
export function errorText(error: unknown): string {
  // The node limits how fast new wallets are set up, and answers 429 to the ones over it: nothing was recorded, so trying again later is the whole answer.
  if (error instanceof EngineError && error.status === 429) return error.tierLimit === null ? "Too many requests have been sent from your account in a short time. Please try again later." : describeTierRate(error.tierLimit);
  const subAccount = describeSubAccountError(error);
  if (subAccount !== null) return subAccount;
  if (error instanceof EngineError && error.screening === "busy") return "Your request could not be checked at the moment because the server is handling a high number of requests. Please try again in a few seconds.";
  if (error instanceof EngineError && error.screening === "duplicate") return "This request has already been sent and is being checked. Please wait for the result before sending it again.";
  if (error instanceof EngineError) return error.reject ? describeReject(error.reject) : error.message;
  return error instanceof Error ? error.message : "An unexpected error occurred. Please try again.";
}

/**
 * Whether a failed background read is the node not being verified (yet, or any longer): the
 * attestation banner says so, once, and the read runs again when trust returns, so it must say
 * nothing itself. A wallet reattaches on page load before the node has attested, so every read that
 * starts there meets this (monkey-trading/console#202).
 */
export const awaitsTrust = (error: unknown): boolean => error instanceof UntrustedError;

/** Marks the caller as refused when `reject` names a region the node does not serve; true if it did. */
export function noteRegionRefusal(store: ConsoleStore, reject: Reject): boolean {
  if (reject.kind !== "access") return false;
  const { reason } = reject;
  if (reason !== "united_states" && reason !== "sanctioned_jurisdiction") return false;
  store.patch({ blocked: reason satisfies BlockReason });
  return true;
}

/** Marks the caller as refused when `error` is an access refusal; true if it was. */
export function noteAccess(store: ConsoleStore, error: unknown): boolean {
  return error instanceof EngineError && error.reject !== null && error.reject !== undefined && noteRegionRefusal(store, error.reject);
}
