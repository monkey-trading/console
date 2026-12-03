/** What the user can do: connect a wallet, deposit, declare eligibility, trade, and withdraw. */

import type { Deploy } from "../engine/deploy";
import { FAUCET_USDC, faucetAvailable } from "../engine/faucet-gate";
import { cancelTypedData, eligibilityTypedData, orderTypedData, STATEMENTS, withdrawalTypedData } from "../engine/eip712";
import type { EligibilityClass, OrderKind, Side } from "../engine/types";
import type { Wallet } from "../engine/wallet";
import { saveChoice } from "../engine/wallet-persist";
import { UntrustedError } from "../engine/trust-errors";
import { fixedFromWire, fixedToWire, formatFixedPlaces, parseFixed, type Fixed } from "../fixed";
import { formatUsdc } from "../vault";
import { describeGuaranteeMargin } from "../guaranteed-words";
import { describeNamedLevels, describeTrailTooClose } from "../level-words";
import { levelsWire, type Levels } from "../levels";
import { describeReject } from "../messages";
import { noPriceRefusal } from "../unpriced";
import { loadAccount } from "./account";
import { authorizeBrowser, ensureLogin, liveSessionKey } from "./session";
import { sessionSigned } from "./session-signed";
import { abandoned, domainOf, errorText, notBusy, noteRegionRefusal, prompting, REQUEST_TTL_MS, signed, usableWallet } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";
import { noteSentDeposit, readPendingDeposits } from "./deposits";
import { noteDeposit } from "./setup";
import { readWalletUsdc } from "./wallet-usdc";
import { followWallet } from "./wallet-follow";
import { SUB_ACCOUNT_WITHDRAW_NOTE } from "../sub-accounts";
import { forgetAccounts, hasRememberedAccount, notifyFor } from "./acting";
import { adoptStoredKey, KEY_EXPIRED, NO_ACCOUNT, NO_SESSION, release, sessionEnded } from "./wallet-session";

export { REQUEST_TTL_MS, STATEMENTS };
export { disconnectWallet, storedKeyChanged, walletSessionEnded } from "./wallet-session";
export { authorizeBrowser } from "./session";

/** Offers to add the deployment's USDC to the wallet that just connected. The wallet shows its own balance, and a decline or a wallet that cannot needs no word. */
function offerUsdcImport(wallet: Wallet): void {
  if (wallet.readOnly || wallet.suggestUsdc === undefined) return;
  void wallet.suggestUsdc().then(() => undefined, () => undefined);
}

export async function connectWallet(store: ConsoleStore, optionId: string, quiet = false, connected?: Wallet): Promise<boolean> {
  store.clearNotice("wallet"); // how the last connection ended stays beside the Connect button until the next connect
  try {
    // A previous disconnect's revocation and release run to the end before a new wallet adopts the
    // store, so a WalletConnect relay is never closed under a fresh pairing. The promise stays
    // installed until it settles: a second connect waits on the same cleanup, not a cleared slot.
    if (store.walletCleanup !== null) {
      const cleanup = store.walletCleanup;
      // Bounded by the revocation's own request expiry: past it the signature could not be accepted,
      // so the connect proceeds and the late cleanup settles in the background.
      await Promise.race([cleanup, new Promise((resolve) => setTimeout(resolve, REQUEST_TTL_MS))]);
      if (store.walletCleanup === cleanup) store.walletCleanup = null;
    }
    // The session went to another node's store while the cleanup ran: no wallet is asked for a store no screen reads.
    if (store.movedAway) {
      release(store, connected ?? null);
      return false;
    }
    const wallet = connected ?? (await store.deps.wallets.connect(optionId));
    // Or while the wallet answered: what arrived ends, and nothing is kept.
    if (store.movedAway) {
      release(store, wallet);
      return false;
    }
    if (quiet && store.liveWallet !== null && store.liveWallet !== wallet) {
      release(store, wallet); // a quiet connect never replaces a wallet that connected while it waited; the stale one ends
      return false;
    }
    if (store.liveWallet !== wallet) {
      // The wallet this one replaces keeps no session open, and nothing of its sub-accounts stays in the browser.
      if (store.liveWallet !== null) forgetAccounts(store, store.liveWallet);
      release(store, store.liveWallet);
      // The old connection's key, expiry, in-flight login, refusal and setup do not carry to the new wallet.
      // A wallet the connector just put on the deployment's chain is there; one handed over, such as the
      // account a wallet switched to, stays where the wallet said it was.
      store.sessionKey = null;
      store.sessionLogin = null;
      store.subKeys.clear();
      store.patch({ ...NO_SESSION, ...(connected === undefined ? { walletChain: null } : {}) });
    }
    store.liveWallet = wallet;
    store.patch(NO_ACCOUNT);
    store.setWallet({ address: wallet.address, label: wallet.label, ...(wallet.readOnly ? { readOnly: true } : {}) });
    // The wallet's own account and chain changes are followed from now on; an account it moves to connects as this one did.
    followWallet(store, wallet, (next) => connectWallet(store, next.topic !== undefined ? "walletconnect" : "injected", true, next));
    // Before the key and the account, as nothing is signed for the node until the vault's release has
    // been read, and before the offer below: its prompt would hold the wallet from answering the read.
    await store.deps.client.readChainThrough(wallet.chainReads ?? null);
    // The connection may have ended while the wallet answered: nothing of it is stored or adopted.
    if (store.liveWallet !== wallet) return false;
    if (!quiet) offerUsdcImport(wallet);
    // The choice persists only now that the wallet is adopted: a refused connect, quiet or not, leaves storage alone.
    const choice = wallet.topic !== undefined ? { kind: "walletconnect" as const, topic: wallet.topic } : optionId === "injected" ? { kind: "injected" as const } : null;
    if (store.deps.persistence !== undefined && choice !== null) saveChoice(store.deps.persistence, choice);
    // A key stored for this account, chain and vault is reused with no signature. A reload that re-attached
    // its connection by itself and finds the key expired ends as any expiry does. A connect the user just
    // made, by pressing it or by the pairing a reload falls back to, is the reconnection that would ask for.
    const reattached = quiet && (connected !== undefined || optionId !== "walletconnect");
    // A sub-account remembered for this wallet may hold a key that is still live: the main key's expiry then drops it alone, as it does with that account in use.
    if (adoptStoredKey(store, wallet) === "expired" && reattached && !hasRememberedAccount(store, wallet.address)) {
      sessionEnded(store, KEY_EXPIRED);
      return false;
    }
    // The mock's demo account, connected on load, holds a key as a returning trader does. Everything else asks through setup.
    if (quiet && store.deps.client.signatures === "none") await ensureLogin(store, "wallet");
    void readWalletUsdc(store);
    void readPendingDeposits(store);
    await loadAccount(store, true);
    // A declared wallet has no popup, so the signature that lets this browser trade is asked for here, but only for a connect the user made.
    if (!reattached && store.liveWallet === wallet && store.getSnapshot().eligibility !== null && liveSessionKey(store) === null) void authorizeBrowser(store, "wallet");
    return true;
  } catch (error) {
    // A node that cannot be trusted is reported by the attestation banner and the stream, once; the account read waiting on the same check does not repeat it.
    if (!store.noteAccess(error) && !(error instanceof UntrustedError)) store.notify("wallet", error instanceof Error ? error.message : "Your wallet did not connect.");
    if (!store.getSnapshot().wallet) store.liveWallet = null;
    return false;
  }
}


/** Signs and sends the declaration, then reads the account again, so what comes next sees it. True when this connection's declaration was recorded. */
export async function attestEligibility(store: ConsoleStore, cls: EligibilityClass): Promise<boolean> {
  const wallet = store.liveWallet;
  const out = await signed(store, "setup", `sign the declaration "${STATEMENTS[cls].replace(/\.$/, "")}"`, (t, account) => eligibilityTypedData(domainOf(store), account, cls, t), (auth, wallet) =>
    store.deps.client.attestEligibility({ account: wallet.address, class: cls, auth }), "sign-again",
  );
  if (!out.ok) return false;
  const refused = out.result.events.find((e) => e.type === "eligibility_rejected");
  // The node screens a declaration in the log: a region it does not serve answers here, not as a 403.
  if (refused && refused.type === "eligibility_rejected") {
    if (!noteRegionRefusal(store, refused.reason)) store.notify("setup", describeReject(refused.reason));
  }
  await store.refresh(true);
  return refused === undefined && store.liveWallet === wallet;
}

/** Sends a deposit from the wallet to the vault, approving the vault first if needed; the node credits it once it is final. */
export async function deposit(store: ConsoleStore, amount: Fixed, surface: NoticeSurface = "deposit"): Promise<void> {
  store.clearNotice(surface);
  const wallet = usableWallet(store, "deposit", surface);
  if (!wallet) return;
  const shown = formatUsdc(amount);
  store.patch({ busy: true });
  try {
    await prompting(store, wallet, surface, `Confirm the request in your wallet to deposit ${shown} to the vault. Your wallet may first ask you to approve the amount of USDC.`, (progress) => wallet.deposit(amount, progress));
    noteDeposit(store, amount);
    noteSentDeposit(store, amount);
    void readWalletUsdc(store, true);
    await store.refresh(true);
  } catch (error) {
    if (!abandoned(store, wallet, error) && !store.noteAccess(error)) store.notify(surface, errorText(error));
  } finally {
    notBusy(store, wallet);
  }
}

/**
 * The dev-only faucet (monkey-trading/console#44, #290): tops the wallet's gas up to 1 ETH through
 * `anvil_setBalance` on the build's pinned RPC, then mints 10,000 mock USDC to it from one of Anvil's
 * unlocked accounts through the same RPC, so the wallet is never asked. A pinned RPC that is not
 * Anvil is named, not guessed at, and nothing is minted then. True when the mint went through and
 * this wallet is still the one connected.
 */
export async function fundWithAnvil(store: ConsoleStore, deploy: Deploy, surface: NoticeSurface = "faucet"): Promise<boolean> {
  if (!faucetAvailable(deploy)) return false;
  store.clearNotice(surface);
  const wallet = store.liveWallet;
  if (wallet === null) {
    store.notify(surface, "Connect a wallet to use the faucet.");
    return false;
  }
  if (wallet.readOnly === true) {
    store.notify(surface, "You are viewing this account in read-only mode, so the faucet cannot fund it.");
    return false;
  }
  const { rpcUrl, usdc } = deploy;
  // faucetAvailable has checked both: a build without them shows no faucet.
  if (rpcUrl === null || usdc === null) return false;
  store.patch({ busy: true });
  try {
    // The transport and its ABI encoding load with the first funding request, not with the page.
    const { mintFromAnvil, postJsonRpc, topUpGas } = await import("../engine/faucet");
    const gas = await topUpGas(rpcUrl, wallet.address, postJsonRpc);
    if (!gas.ok) {
      if (store.liveWallet === wallet) store.notify(surface, gas.notAnvil
        ? `The faucet works only on a local test chain, and the connected chain is not one (${gas.detail}).`
        : `The faucet could not add gas to your wallet: ${gas.detail}.`);
      return false;
    }
    const minted = await mintFromAnvil(rpcUrl, usdc, wallet.address, FAUCET_USDC, postJsonRpc);
    if (!minted.ok) {
      if (store.liveWallet === wallet) store.notify(surface, minted.notAnvil
        ? `The faucet works only on a local test chain, and the connected chain is not one (${minted.detail}).`
        : `The faucet could not create test USDC: ${minted.detail}.`);
      return false;
    }
    void readWalletUsdc(store, true);
    return store.liveWallet === wallet; // a mint for the old wallet settles nothing for the connection that came next
  } catch (error) {
    if (store.liveWallet === wallet) store.notify(surface, errorText(error));
    return false;
  } finally {
    notBusy(store, wallet);
  }
}

export interface OrderParams {
  market: number;
  side: Side;
  qty: Fixed;
  /** A market order carries the price the user was shown and their slippage bound; a limit or stop order its trigger. */
  kind: { kind: "market"; quoted: Fixed; slippageBps: number } | { kind: "limit" | "stop"; price: Fixed };
  reduceOnly: boolean;
  /** From V79, the take profit and stop loss the position the order leaves on its side takes, signed with the order. */
  levels?: Levels;
}

/**
 * Places an order. A market order carries the quote shown to the user and their slippage bound.
 * True when the order filled or rests; false when it was refused, cancelled unfilled, or never reached the node.
 * A fill or a resting order is the screen's to show; a refusal says why on `surface`, the control that placed it.
 */
export async function placeOrder(store: ConsoleStore, params: OrderParams, surface: NoticeSurface = "ticket"): Promise<boolean> {
  const market = store.getSnapshot().markets.find((m) => m.id === params.market);
  if (!market || params.qty <= 0n) return false;
  const qty = fixedToWire(params.qty);
  const kind: OrderKind =
    params.kind.kind === "market"
      ? { kind: "market", quoted: fixedToWire(params.kind.quoted), max_slippage_bps: params.kind.slippageBps }
      : { kind: params.kind.kind, price: fixedToWire(params.kind.price) };
  const levels = params.levels === undefined ? {} : levelsWire(params.levels);
  const order = { client_id: store.id(), market: market.id, side: params.side, qty, kind, reduce_only: params.reduceOnly, ...levels };
  const at = params.kind.kind === "market" ? `at ${formatFixedPlaces(params.kind.quoted, market.places)} with a maximum slippage of ${params.kind.slippageBps} bps` : `with a ${params.kind.kind} order at ${formatFixedPlaces(params.kind.price, market.places)}`;
  const named = params.levels === undefined ? null : describeNamedLevels(params.levels, market.places);
  const summary = `${params.side} ${qty} ${market.symbol} ${at}${params.reduceOnly ? " (reduce only)" : ""}${named === null ? "" : `, and set ${named}`}`;
  const out = await sessionSigned(store, surface, summary, (t, account) => orderTypedData(domainOf(store), { ...order, account }, t), (auth, _wallet, account) =>
    store.deps.client.placeOrder({ ...order, account, auth }), "report",
  );
  if (!out.ok) return false;
  const rejected = out.result.events.find((e) => e.type === "order_rejected");
  const filled = out.result.events.some((e) => e.type === "fill");
  const cancelled = out.result.events.some((e) => e.type === "order_cancelled");
  const refused = rejected && rejected.type === "order_rejected" ? rejected.reason : null;
  // A trailing stop's refusal names its first stop, a price the trader never typed, so it is worded as a distance.
  const trail = params.levels?.trailBps ?? null;
  const trailClose = refused?.kind === "level_too_close" && trail !== null && fixedFromWire(refused.level) !== params.levels?.takeProfit ? describeTrailTooClose(refused, trail) : null;
  if (refused !== null && refused.kind !== "no_price") notifyFor(store, out.account, surface, trailClose ?? (refused.kind === "insufficient_margin" && params.levels?.guaranteed === true ? describeGuaranteeMargin(refused, true) : describeReject(refused)));
  else if (refused === null && !filled && cancelled) notifyFor(store, out.account, surface, "Your order could not be filled, so it has been cancelled.");
  await store.refresh(true);
  // A refusal for want of a price names why from the market's pricing the read above brought.
  if (refused?.kind === "no_price") notifyFor(store, out.account, surface, noPriceRefusal(store.getSnapshot().markets.find((m) => m.id === market.id)?.view.pricing));
  return rejected === undefined && (filled || !cancelled);
}

export async function cancelOrder(store: ConsoleStore, orderId: number): Promise<void> {
  const out = await sessionSigned(store, "orders", `cancel order ${orderId}`, (t, account) => cancelTypedData(domainOf(store), { account, order_id: orderId }, t), (auth, _wallet, account) =>
    store.deps.client.cancelOrder({ account, order_id: orderId, auth }), "sign-again",
  );
  if (!out.ok) return;
  const refused = out.result.events.find((e) => e.type === "order_rejected");
  if (refused && refused.type === "order_rejected") notifyFor(store, out.account, "orders", describeReject(refused.reason));
  await store.refresh(true);
}

/** Asks to withdraw `amount`; true when the node took the request, false when it refused it. */
export async function withdraw(store: ConsoleStore, amount: Fixed): Promise<boolean> {
  // A sub-account's cash leaves through the main account, which the node enforces; the console never asks it.
  if (store.getSnapshot().subAccounts.acting !== null) {
    store.notify("withdraw", SUB_ACCOUNT_WITHDRAW_NOTE);
    return false;
  }
  const wire = fixedToWire(amount);
  const out = await signed(store, "withdraw", `withdraw ${wire} USDC`, (t, account) => withdrawalTypedData(domainOf(store), account, wire, t), (auth, wallet) =>
    store.deps.client.withdraw({ account: wallet.address, amount: wire, auth }), "report",
  );
  if (!out.ok) return false;
  const refused = out.result.events.find((e) => e.type === "withdrawal_rejected");
  if (refused && refused.type === "withdrawal_rejected") {
    store.notify("withdraw", describeReject(refused.reason));
    await store.refresh(true);
    return false;
  }
  // A queued or approved withdrawal is the queue's and the claims' to show.
  await store.refresh(true);
  return true;
}

/** Parses an amount typed by the user, or null: digits and one decimal point only, so `100,50` is refused, not read as 10050. */
export function parseAmount(text: string): Fixed | null {
  const value = parseFixed(text);
  return value !== null && value > 0n ? value : null;
}
