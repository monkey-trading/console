/** Follows what the node streams besides its log: the connected account's executable quotes and withdrawal authorizations, the server's operating state and the operator's status notice. */

import type { ClientEvent } from "../engine/client";
import { sameNotice } from "../engine/notice-types";
import type { SignedWithdrawal } from "../engine/types";
import { creditedGroups } from "../portfolio";
import { quoteMarkets } from "../quotes";
import { actingAddress } from "../sub-accounts";
import type { ConsoleState } from "./state";
import type { ConsoleStore } from "./store";

/** The state after a quote, a refused quote request, an authorization, the server's state or the notice arrives, or shown messages are withdrawn; null when the event changes nothing. */
export function applyFeedEvent(state: ConsoleState, event: ClientEvent): Partial<ConsoleState> | null {
  if (event.type === "server") return { server: event.server };
  if (event.type === "notice") return sameNotice(state.notice, event.notice) ? null : { notice: event.notice };
  const mine = actingAddress(state)?.toLowerCase();
  if (event.type === "quote") {
    // A quote for a market the console no longer asks about may be stale, so it is not kept.
    if (event.quote.account.toLowerCase() !== mine || !state.quoted.includes(event.quote.market)) return null;
    return { quotes: { ...state.quotes, [event.quote.market]: event.quote }, quoteError: null };
  }
  if (event.type === "quote_error") return mine === undefined ? null : { quotes: {}, quoteError: event.error };
  // A quote from before an outage is not executable; the reconnected stream sends fresh ones.
  if (event.type === "feed" && event.status === "stale") return Object.keys(state.quotes).length === 0 ? null : { quotes: {} };
  if (event.type === "unconfirmed") return withdrawn(state, event.offsets);
  if (event.type === "withdrawal") {
    const signed = event.withdrawal;
    if (signed.account.toLowerCase() !== state.wallet?.address.toLowerCase() || signed.authorization === undefined) return null;
    return { authorizations: keepLatest(state.authorizations, signed) };
  }
  return null;
}

/** The activity lines and the account notice that messages no chain point confirmed showed, taken away; null when they showed none. */
function withdrawn(state: ConsoleState, offsets: readonly string[]): Partial<ConsoleState> | null {
  const shown = (offset: string | undefined) => offset !== undefined && offsets.includes(offset);
  const feed = state.feed.filter((line) => !shown(line.offset));
  const notices = { ...state.notices };
  if (shown(notices.account?.offset)) delete notices.account;
  return feed.length === state.feed.length && notices.account === state.notices.account ? null : { feed, notices };
}

/**
 * `authorizations` with `signed` in place of its payout's, unless the one held is newer: a later
 * signer epoch, or the same epoch and a later expiry. The stream and the node's payouts list both
 * arrive here, in either order.
 */
export function keepLatest(authorizations: readonly SignedWithdrawal[], signed: SignedWithdrawal): SignedWithdrawal[] {
  const held = authorizations.find((w) => w.nonce === signed.nonce)?.authorization;
  const next = signed.authorization;
  if (held !== undefined && next !== undefined && (held.signer_epoch > next.signer_epoch || (held.signer_epoch === next.signer_epoch && held.expires_at >= next.expires_at))) return [...authorizations];
  return [...authorizations.filter((w) => w.nonce !== signed.nonce), signed];
}

/** Applies each quote, authorization, server state and notice the client reports to the store; returns the unsubscribe. */
export function followAccountFeeds(store: ConsoleStore): () => void {
  return store.deps.client.watch((event) => {
    const change = applyFeedEvent(store.getSnapshot(), event);
    if (change !== null) store.patch(change);
  });
}

/**
 * What the quote request depends on: the account, the selected market, the markets held, and whether
 * the account is credited, so a request the node refused before the credit is sent again after it.
 * The request is sent again only when this changes.
 */
export function quoteSyncKey(state: ConsoleState): string {
  return JSON.stringify([actingAddress(state), state.selected, state.account?.positions.map((p) => p.market) ?? [], hedgedMarkets(state), state.account !== null]);
}

/** The markets of the account's credited hedges, which are quoted ahead of the other markets it holds. */
function hedgedMarkets(state: ConsoleState): number[] {
  return creditedGroups(state.account?.portfolio).flatMap((group) => group.members);
}

/**
 * Asks the node for the connected account's quotes in the selected market and those it holds, or for
 * none without a wallet, and drops the quotes of markets it no longer asks about, which stop updating.
 */
export function syncQuotes(store: ConsoleStore): void {
  const { wallet, selected, account, quotes } = store.getSnapshot();
  const markets = wallet === null ? [] : quoteMarkets(selected, account?.positions.map((p) => p.market) ?? [], hedgedMarkets(store.getSnapshot()));
  const kept = Object.fromEntries(Object.entries(quotes).filter(([market]) => markets.includes(Number(market))));
  store.patch({ quoted: markets, quotes: kept });
  const acting = actingAddress(store.getSnapshot());
  store.deps.client.quotes(wallet === null || acting === null ? null : { account: acting, markets });
}

/** The connected account's authorization for payout `nonce`, when the stream or a search found it. */
export function authorizationFor(state: ConsoleState, nonce: number): SignedWithdrawal | null {
  return state.authorizations.find((w) => w.nonce === nonce) ?? null;
}
