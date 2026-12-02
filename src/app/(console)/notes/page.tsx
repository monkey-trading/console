/** The senior notes screen: subscribe, see a holding's value and coupon, and queue a redemption. */

import type { Metadata } from "next";

import { NotesPage } from "@/components/notes/NotesPage";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: `Senior notes | ${SITE_NAME}` };

export default function Page() {
  return <NotesPage />;
}
