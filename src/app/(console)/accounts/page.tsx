/** The accounts screen: the wallet's sub-accounts and the cash between its accounts. */

import type { Metadata } from "next";

import { AccountsPage } from "@/components/AccountsPage";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: `Accounts | ${SITE_NAME}` };

export default function Page() {
  return <AccountsPage />;
}
