/** The Accounts page's read: the account read of the wallet's main account and each sub-account, which the stream's events for any of them read again at once. */

import { EngineError } from "../engine/client";
import { decodeAccount } from "../models";
import type { AccountsRead } from "../accounts-view";
import { ownedAddresses } from "../sub-accounts";
import type { FeedSpec } from "./house-stats";
import type { ConsoleState } from "./state";
import type { ConsoleStore } from "./store";

/** How often the accounts are read again between the stream's events. */
const ACCOUNTS_EVERY_MS = 10_000;

/** The feed key for the wallet's accounts, which changes with the wallet and with a sub-account opened. */
export const accountsKey = (state: Pick<ConsoleState, "wallet" | "subAccounts">): string => `accounts:${ownedAddresses(state).join(",")}`;

/** The read of each of the wallet's accounts; an account the node does not hold yet (404) reads as null. */
export function accountsFeed(store: ConsoleStore, state: Pick<ConsoleState, "wallet" | "subAccounts">): FeedSpec<AccountsRead> {
  const addresses = ownedAddresses(state);
  return {
    key: accountsKey(state),
    everyMs: ACCOUNTS_EVERY_MS,
    read: async () => {
      const reads = await Promise.all(addresses.map(async (address) => {
        try {
          return [address, decodeAccount(await store.deps.client.account(address))] as const;
        } catch (error) {
          if (error instanceof EngineError && error.status === 404) return [address, null] as const;
          throw error;
        }
      }));
      return Object.fromEntries(reads);
    },
  };
}
