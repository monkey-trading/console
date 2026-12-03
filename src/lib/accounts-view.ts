/** What the Accounts page shows of the wallet's accounts, and what it checks before a transfer is signed. */

import { freeCash, withdrawableOf } from "./account-figures";
import { fixedToWire, formatFixedPlaces, type Fixed } from "./fixed";
import type { AccountModel } from "./models";
import { slotsOf } from "./tier-view";
import { MAIN_NAME, MAX_SUB_ACCOUNTS, subAccountName, type OwnedAccount } from "./sub-accounts";

/** An account of the wallet as the page lists it: the main account first, then each sub-account in index order. */
export interface AccountRow {
  /** The account's address, lower case. */
  address: string;
  name: string;
  /** What the node holds for it, or null while it holds nothing: a sub-account no cash has reached. */
  account: AccountModel | null;
}

/** The accounts the last read of each held, by lower-case address. */
export type AccountsRead = Readonly<Record<string, AccountModel | null>>;

/** The wallet's accounts in the order the page lists them, with what the read holds for each (null before the read). */
export function accountRows(owner: string, owned: readonly OwnedAccount[], read: AccountsRead | null): AccountRow[] {
  const held = (address: string) => read?.[address] ?? null;
  const main = owner.toLowerCase();
  return [{ address: main, name: MAIN_NAME, account: held(main) }, ...owned.map((a) => ({ address: a.account, name: subAccountName(a.index), account: held(a.account) }))];
}

/** The index the next sub-account opens at, or null once the wallet has the most it may. */
export const nextIndex = (owned: readonly OwnedAccount[]): number | null => (owned.length >= MAX_SUB_ACCOUNTS ? null : owned.length);

/** The page warns an account whose equity stands under this many times its close-out level, which is where a fall of less than half of its equity closes it out. */
const WARN_TIMES = 2n;

/** Whether an account that holds positions has equity under twice its close-out level (the node's maintenance requirement). */
export function nearCloseout(account: AccountModel | null): boolean {
  const level = account?.requirements?.maintenanceMargin;
  return account !== null && level !== undefined && account.positions.length > 0 && account.equity < level * WARN_TIMES;
}

/** The least a transfer moves, as the engine holds it: 1 USDC. */
export const MIN_TRANSFER: Fixed = 1_000_000_000n;

/** What the Max button puts in the amount: every place of the cash that may leave. */
export const maxAmount = (available: Fixed): string => fixedToWire(available);

/** The figures an account's card shows, as label and value; an account the node holds nothing for shows zeros. */
export function cardFigures(account: AccountModel | null): [string, string][] {
  const usd = (value: Fixed) => `$${formatFixedPlaces(value, 2)}`;
  if (account === null) return [["Equity", "$0.00"], ["Free margin", "$0.00"], ["Withdrawable", "$0.00"], ["Margin", "$0.00"], ["Open positions", "0"], ["Working orders", "0"]];
  return [
    ["Equity", usd(account.equity)], ["Free margin", usd(freeCash(account))], ["Withdrawable", usd(withdrawableOf(account))], ["Margin", usd(account.margin)],
    ["Open positions", String(account.positions.length)], ["Working orders", String(slotsOf(account).resting)],
  ];
}

/** What stops a transfer of `amount` from `from` to `to` before anything is signed, as a sentence; null when nothing does. `available` is what `from` may send now, null while unread. */
export function transferProblem(from: AccountRow | undefined, to: AccountRow | undefined, amount: Fixed | null, available: Fixed | null): string | null {
  if (from === undefined || to === undefined) return "Choose the account the cash leaves and the account it goes to.";
  if (from.address === to.address) return "Choose two different accounts.";
  if (amount === null) return null;
  if (amount < MIN_TRANSFER) return "The minimum transfer is 1 USDC.";
  if (available !== null && amount > available) return `You can transfer at most $${formatFixedPlaces(available, 2)} from ${from.name} at the moment.`;
  return null;
}
