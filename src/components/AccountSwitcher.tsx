"use client";

/** The top bar's account switcher: which of the wallet's accounts the whole terminal acts for. It appears once the wallet has a sub-account. */

import { chooseAccount } from "@/lib/store/acting";
import { MAIN_NAME, offersSubAccounts, subAccountName } from "@/lib/sub-accounts";

import { useConsole, useSession } from "./ConsoleProvider";
import { Select } from "./Select";

const MAIN = "main";

/** The switcher, shown for a wallet that can sign once the server runs V98 and the wallet owns a sub-account. */
export function AccountSwitcher() {
  const { wallet, subAccounts, protocolVersion, busy } = useConsole();
  const { store } = useSession();
  if (wallet === null || wallet.readOnly === true || !offersSubAccounts(protocolVersion) || subAccounts.owned.length === 0) return null;
  const options = [{ value: MAIN, label: MAIN_NAME }, ...subAccounts.owned.map((a) => ({ value: a.account, label: subAccountName(a.index) }))];
  return (
    <div className="w-44">
      <Select label="Account in use" hideLabel disabled={busy} align="end" value={subAccounts.acting ?? MAIN} options={options} onChange={(value) => chooseAccount(store, value === MAIN ? null : value)} />
    </div>
  );
}
