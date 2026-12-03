"use client";

/** The top bar's account switcher: which of the wallet's accounts the whole terminal acts for. It appears once the wallet has a sub-account. */

import { chooseAccount } from "@/lib/store/acting";
import { MAIN_NAME, offersSubAccounts, subAccountName } from "@/lib/sub-accounts";

import { useConsole, useSession } from "./ConsoleProvider";
import { Select } from "./Select";

const MAIN = "main";

/** The switcher's choices: the main account first, then each sub-account in index order. */
export const accountOptions = (owned: readonly { index: number; account: string }[]) => [{ value: MAIN, label: MAIN_NAME }, ...owned.map((a) => ({ value: a.account, label: subAccountName(a.index) }))];

/** The switcher, shown for a wallet that can sign once the server runs V98 and the wallet owns a sub-account; its place is held from the moment the server is known to run V98 until the wallet's account is read. */
export function AccountSwitcher() {
  const { wallet, subAccounts, protocolVersion, busy } = useConsole();
  const { store } = useSession();
  if (wallet === null || wallet.readOnly === true || !offersSubAccounts(protocolVersion)) return null;
  // Its place is held, empty, until the wallet's account read says whether it has a sub-account, so nothing in the top bar moves when it appears.
  if (subAccounts.owned.length === 0) return subAccounts.read ? null : <div aria-hidden="true" className="h-11 w-44 lg:h-9" />;
  const options = accountOptions(subAccounts.owned);
  return (
    <div className="w-44">
      <Select label="Account in use" hideLabel disabled={busy} align="end" value={subAccounts.acting ?? MAIN} options={options} onChange={(value) => chooseAccount(store, value === MAIN ? null : value)} />
    </div>
  );
}
