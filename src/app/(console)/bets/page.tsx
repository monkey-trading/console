/** The bets screen: yes or no questions on where BTC-USD and ETH-USD settle, bought and sold back at the prices shown. */

import type { Metadata } from "next";

import { BetsPage } from "@/components/bets/BetsPage";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: `Bets | ${SITE_NAME}` };

export default function Page() {
  return <BetsPage />;
}
