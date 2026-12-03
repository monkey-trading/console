/** The owner's accounts: the main account and up to ten sub-accounts, named by their index (owner's decision, monkey-trading/console#561). */

/** The first protocol version in which a sub-account's standing is pooled with its owner's, which the console needs to show one. */
export const SUB_ACCOUNTS_PROTOCOL = 98;

/** The most sub-accounts one owner opens. */
export const MAX_SUB_ACCOUNTS = 10;

/** A sub-account the owner has opened: its index, from 0, and its address. */
export interface OwnedAccount {
  index: number;
  account: string;
}

export const MAIN_NAME = "Main account";

/** The fixed name of the sub-account at `index`: "Sub-account 1" to "Sub-account 10". */
export const subAccountName = (index: number): string => `Sub-account ${index + 1}`;

/** What the owner's accounts are on the page: the selection, the sub-accounts the node lists, and whether the node takes them at all. */
export interface SubAccountsState {
  /** The sub-account the terminal acts for, by lower-case address, or null for the main account. */
  acting: string | null;
  /** The owner's sub-accounts, in index order; empty until the owner's account is read. */
  owned: OwnedAccount[];
  /** Whether a read of the owner's account has settled the selection: the remembered one is restored by the first read that can. */
  read: boolean;
}

export const NO_SUB_ACCOUNTS: SubAccountsState = { acting: null, owned: [], read: false };

/** Whether a node on `protocolVersion` takes sub-accounts. */
export const offersSubAccounts = (protocolVersion: number | null): boolean => protocolVersion !== null && protocolVersion >= SUB_ACCOUNTS_PROTOCOL;

/** The account the terminal acts for: the selected sub-account, or the wallet's own address; null with no wallet. */
export function actingAddress(state: { wallet: { address: string } | null; subAccounts: SubAccountsState }): string | null {
  if (state.wallet === null) return null;
  return state.subAccounts.acting ?? state.wallet.address;
}

/** Whether a wallet's accounts share one MONKEY result, as they do from V98 once it owns a sub-account. */
export const poolsMonkey = (state: { protocolVersion: number | null; subAccounts: SubAccountsState }): boolean => state.subAccounts.owned.length > 0 && offersSubAccounts(state.protocolVersion);

/** Whether the terminal acts for `account` now. */
export const isActing = (state: { wallet: { address: string } | null; subAccounts: SubAccountsState }, account: string): boolean => actingAddress(state)?.toLowerCase() === account.toLowerCase();

/** The name of `address` among the owner's accounts, or null when it is not one of them. */
export function accountNameOf(state: { wallet: { address: string } | null; subAccounts: SubAccountsState }, address: string): string | null {
  if (state.wallet === null) return null;
  const lower = address.toLowerCase();
  if (lower === state.wallet.address.toLowerCase()) return MAIN_NAME;
  const found = state.subAccounts.owned.find((a) => a.account.toLowerCase() === lower);
  return found === undefined ? null : subAccountName(found.index);
}

/** What replaces the Withdraw control for a sub-account (owner's wording, 2026-12-02). */
export const SUB_ACCOUNT_WITHDRAW_NOTE = "A sub-account cannot withdraw. Transfer its cash to your main account and withdraw from there.";

/** What the Deposit form says while a sub-account is in use: the console deposits to the main account only (owner, 2026-12-02). */
export const SUB_ACCOUNT_DEPOSIT_NOTE = "Deposits are made to your main account. To fund this sub-account, transfer cash to it from your main account.";

/** What the deal ticket says of a sub-account with no cash, which only a transfer from the main account funds. */
export const NO_FUNDS_SUB_ACCOUNT = "Transfer cash to this sub-account from your main account to start trading.";

/** The sentence for a node that answered 501 to a sub-account request. */
export const SUB_ACCOUNTS_UNAVAILABLE = "Sub-accounts are not available on this server yet.";

/** Every account of the wallet, the main account first, by lower-case address; empty with no wallet. */
export function ownedAddresses(state: { wallet: { address: string } | null; subAccounts: SubAccountsState }): string[] {
  return state.wallet === null ? [] : [state.wallet.address.toLowerCase(), ...state.subAccounts.owned.map((a) => a.account.toLowerCase())];
}
