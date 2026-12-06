/** The bets page's reads: `GET /v1/binaries`, every question listed with its prices and what each side still takes, and the account's latest bets from its history. */

import { decodeBoard, newestFirst, type BetBoard } from "../bets";
import type { HistoryEvent } from "../engine/types";
import type { FeedSpec } from "./house-stats";
import type { ConsoleStore } from "./store";

/**
 * How often the questions are read again. Their prices move with the index on every price, and a bet is refused once its price has
 * moved past the house's slippage limit, a fraction of a cent, so the price a trader acts on is at most this old.
 */
const BETS_EVERY_MS = 1_000;

/** The feed key for `enclave`, the verified signer whose answers it holds; a different enclave answers afresh. */
export const betsKey = (enclave: string | null): string => `bets:${enclave ?? "-"}`;

/** The questions' read, decoded; a server that predates the binaries answers 404, which a feed reads as not served. */
export function betsFeed(store: ConsoleStore, enclave: string | null): FeedSpec<BetBoard> {
  return { key: betsKey(enclave), everyMs: BETS_EVERY_MS, minEveryMs: BETS_EVERY_MS, read: async () => decodeBoard(await store.deps.client.binaries()) };
}

/** How often the bets' history is read again: the page's own requests, and a history the store reads again, read it at once. */
const BET_HISTORY_EVERY_MS = 10_000;
/** How many of the latest bets bought, sold back and settled the page lists; the account history lists every one. */
export const BET_HISTORY_SHOWN = 20;

/** The feed key of `account`'s bets history. */
export const betHistoryKey = (account: string): string => `bet-history:${account.toLowerCase()}`;

/** `account`'s latest bets bought, sold back and settled, newest first: one history read of each kind, as the route filters one kind at a time. */
export function betHistoryFeed(store: ConsoleStore, account: string): FeedSpec<HistoryEvent[]> {
  const read = async (kind: string) => (await store.deps.client.history(account, { kind, limit: BET_HISTORY_SHOWN })).events;
  return {
    key: betHistoryKey(account), everyMs: BET_HISTORY_EVERY_MS,
    read: async () => newestFirst([...(await read("binary_filled")), ...(await read("binary_payout"))]).slice(0, BET_HISTORY_SHOWN),
  };
}
