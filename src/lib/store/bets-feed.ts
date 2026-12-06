/** The bets page's read: `GET /v1/binaries`, every question listed with its prices and what each side still takes. */

import { decodeBoard, type BetBoard } from "../bets";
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
