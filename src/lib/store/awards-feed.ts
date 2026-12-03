/** The awards card's read: `GET /v1/awards`, the bug bounty awards and the queue each staking period's close pays first. */

import type { AwardsView } from "../engine/award-types";
import type { FeedSpec } from "./house-stats";
import type { ConsoleStore } from "./store";

/** How often the awards are read again: a vote approves one and a staking period's close pays them, each at most every few minutes. */
const AWARDS_EVERY_MS = 30_000;

/** The awards read for `enclave`, the verified signer whose answers it holds; a server that predates the awards answers 404, which a feed reads as not served. */
export function awardsFeed(store: ConsoleStore, enclave: string | null): FeedSpec<AwardsView> {
  return { key: `awards:${enclave ?? "-"}`, everyMs: AWARDS_EVERY_MS, read: () => store.deps.client.stats.awards() };
}
