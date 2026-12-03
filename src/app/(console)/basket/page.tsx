/** The basket screen: one order in several markets that fills every leg or none. */

import type { Metadata } from "next";

import { BasketPage } from "@/components/BasketPage";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: `Basket order | ${SITE_NAME}` };

export default function Page() {
  return <BasketPage />;
}
